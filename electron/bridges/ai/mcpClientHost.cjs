"use strict";

function fingerprintServer(server) {
  return JSON.stringify({
    url: server.url,
    headers: server.headers || {},
    skipTLSVerify: server.skipTLSVerify === true,
  });
}

function createInsecureFetch() {
  // Electron does not expose node:undici. The installed undici package is the
  // same dispatcher the organization-center TLS helper uses.
  const { Agent, fetch } = require("undici");
  const agent = new Agent({ connect: { rejectUnauthorized: false } });
  return (url, init) => fetch(url, { ...init, dispatcher: agent });
}

function serializeToolResult(result) {
  if (result == null) return { ok: true, result: null };
  if (typeof result === "string" || typeof result === "number" || typeof result === "boolean") {
    return { ok: true, result };
  }
  const record = result && typeof result === "object" ? result : {};
  if (record.isError) {
    const text = extractTextContent(record);
    return { ok: false, error: text || "MCP tool returned an error." };
  }
  const text = extractTextContent(record);
  if (text && !record.structuredContent) {
    return { ok: true, result: text };
  }
  if (record.structuredContent != null) {
    return { ok: true, result: record.structuredContent };
  }
  return { ok: true, result: record };
}

function extractTextContent(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const texts = content
    .filter((part) => part && (part.type === "text" || typeof part.text === "string"))
    .map((part) => String(part.text || "").trim())
    .filter(Boolean);
  return texts.join("\n");
}

function publicTool(serverName, tool) {
  return {
    serverName,
    toolName: String(tool?.name || "").trim(),
    description: typeof tool?.description === "string" ? tool.description : "",
    inputSchema: tool?.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object" },
  };
}

async function defaultLoadSdk() {
  const clientMod = await import("@modelcontextprotocol/sdk/client/index.js");
  const httpMod = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  return {
    Client: clientMod.Client,
    StreamableHTTPClientTransport: httpMod.StreamableHTTPClientTransport,
  };
}

function createMcpClientHost(options = {}) {
  const loadSdk = options.loadSdk || defaultLoadSdk;
  const connections = new Map();

  async function closeConnection(name) {
    const current = connections.get(name);
    if (!current) return;
    connections.delete(name);
    try { await current.client?.close?.(); } catch { /* ignore */ }
    try { await current.transport?.close?.(); } catch { /* ignore */ }
    try { await current.transport?.terminateSession?.(); } catch { /* ignore */ }
  }

  async function closeAll() {
    const names = [...connections.keys()];
    await Promise.all(names.map((name) => closeConnection(name)));
  }

  async function connectServer(server) {
    const sdk = await loadSdk();
    const Client = sdk.Client;
    const Transport = sdk.StreamableHTTPClientTransport;
    if (!Client || !Transport) {
      throw new Error("MCP HTTP client SDK is unavailable.");
    }
    const transportOptions = {
      requestInit: {
        headers: server.headers || {},
      },
    };
    if (server.skipTLSVerify) {
      transportOptions.fetch = createInsecureFetch();
    }
    const transport = new Transport(new URL(server.url), transportOptions);
    const client = new Client({ name: "netcatty", version: "1.0.0" });
    await client.connect(transport);
    const listed = await client.listTools();
    const tools = [];
    const first = Array.isArray(listed?.tools) ? listed.tools : [];
    tools.push(...first);
    let cursor = listed?.nextCursor;
    while (cursor) {
      const page = await client.listTools({ cursor });
      tools.push(...(Array.isArray(page?.tools) ? page.tools : []));
      cursor = page?.nextCursor;
    }
    return {
      fingerprint: fingerprintServer(server),
      client,
      transport,
      tools,
      status: "connected",
      error: null,
      toolCount: tools.length,
    };
  }

  async function ensureServer(server) {
    const current = connections.get(server.name);
    const nextFingerprint = fingerprintServer(server);
    if (current && current.fingerprint === nextFingerprint && current.status === "connected") {
      return current;
    }
    if (current) await closeConnection(server.name);
    try {
      const connected = await connectServer(server);
      connections.set(server.name, connected);
      return connected;
    } catch (err) {
      const failed = {
        fingerprint: nextFingerprint,
        client: null,
        transport: null,
        tools: [],
        status: "error",
        error: err?.message || String(err),
        toolCount: 0,
      };
      connections.set(server.name, failed);
      return failed;
    }
  }

  async function pruneServers(servers) {
    const wanted = new Map((servers || []).map((server) => [server.name, fingerprintServer(server)]));
    for (const [name, connection] of [...connections.entries()]) {
      const nextFingerprint = wanted.get(name);
      if (!nextFingerprint || nextFingerprint !== connection.fingerprint) {
        await closeConnection(name);
      }
    }
  }

  async function syncServers(servers) {
    await pruneServers(servers);
    const statuses = [];
    for (const server of servers || []) {
      const connection = await ensureServer(server);
      statuses.push({
        name: server.name,
        url: server.url,
        status: connection.status,
        error: connection.error,
        toolCount: connection.toolCount,
      });
    }
    return statuses;
  }

  async function listTools(servers) {
    const statuses = await syncServers(servers);
    const tools = [];
    for (const server of servers || []) {
      const connection = connections.get(server.name);
      if (!connection || connection.status !== "connected") continue;
      for (const tool of connection.tools) {
        const mapped = publicTool(server.name, tool);
        if (mapped.toolName) tools.push(mapped);
      }
    }
    return { tools, statuses };
  }

  async function testServer(server) {
    await closeConnection(server.name);
    const connection = await ensureServer(server);
    return {
      name: server.name,
      url: server.url,
      status: connection.status,
      error: connection.error,
      toolCount: connection.toolCount,
      tools: connection.status === "connected"
        ? connection.tools.map((tool) => publicTool(server.name, tool)).filter((tool) => tool.toolName)
        : [],
    };
  }

  async function callTool(server, toolName, args) {
    const connection = await ensureServer(server);
    if (connection.status !== "connected" || !connection.client) {
      return { ok: false, error: connection.error || `MCP server "${server.name}" is not connected.` };
    }
    try {
      const result = await connection.client.callTool({
        name: toolName,
        arguments: args && typeof args === "object" ? args : {},
      });
      return serializeToolResult(result);
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  function getStatus(name) {
    const connection = connections.get(name);
    if (!connection) return { status: "idle", error: null, toolCount: 0 };
    return {
      status: connection.status,
      error: connection.error,
      toolCount: connection.toolCount,
    };
  }

  return {
    callTool,
    closeAll,
    closeConnection,
    getStatus,
    listTools,
    pruneServers,
    syncServers,
    testServer,
  };
}

module.exports = {
  createMcpClientHost,
  fingerprintServer,
  serializeToolResult,
};
