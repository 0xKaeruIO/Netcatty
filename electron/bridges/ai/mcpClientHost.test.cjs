const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpClientHost, serializeToolResult } = require("./mcpClientHost.cjs");

function fakeServer(name = "docs") {
  return {
    name,
    url: "https://mcp.docs.astro.build/mcp",
    headers: { Authorization: "Bearer x" },
    skipTLSVerify: false,
  };
}

function createFakeSdk(options = {}) {
  const calls = [];
  class StreamableHTTPClientTransport {
    constructor(url, transportOptions) {
      calls.push({ url: String(url), headers: transportOptions?.requestInit?.headers || {} });
      this.url = url;
    }
    async close() {}
  }
  class Client {
    constructor() {
      this.closed = false;
    }
    async connect() {
      if (options.connectError) throw new Error(options.connectError);
    }
    async listTools() {
      return {
        tools: options.tools || [
          { name: "search", description: "Search docs", inputSchema: { type: "object" } },
        ],
      };
    }
    async callTool(input) {
      calls.push({ callTool: input });
      if (options.callError) throw new Error(options.callError);
      return options.callResult || {
        content: [{ type: "text", text: "hello from mcp" }],
      };
    }
    async close() {
      this.closed = true;
    }
  }
  return {
    calls,
    loadSdk: async () => ({ Client, StreamableHTTPClientTransport }),
  };
}

test("listTools connects and maps HTTP MCP tools", async () => {
  const fake = createFakeSdk();
  const host = createMcpClientHost({ loadSdk: fake.loadSdk });
  const listed = await host.listTools([fakeServer()]);
  assert.equal(listed.tools.length, 1);
  assert.equal(listed.tools[0].serverName, "docs");
  assert.equal(listed.tools[0].toolName, "search");
  assert.equal(listed.statuses[0].status, "connected");
  assert.equal(fake.calls[0].headers.Authorization, "Bearer x");
});

test("skipTLSVerify loads undici instead of node:undici", async () => {
  const calls = [];
  const host = createMcpClientHost({
    loadSdk: async () => ({
      Client: class {
        async connect() {}
        async listTools() { return { tools: [{ name: "search", description: "Search" }] }; }
        async close() {}
      },
      StreamableHTTPClientTransport: class {
        constructor(_url, options) {
          calls.push(options);
        }
        async close() {}
      },
    }),
  });
  const listed = await host.listTools([{
    name: "internal",
    url: "https://mcp.internal.example/mcp",
    headers: {},
    skipTLSVerify: true,
  }]);
  assert.equal(listed.statuses[0].status, "connected");
  assert.equal(typeof calls[0].fetch, "function");
  assert.doesNotMatch(String(calls[0].fetch), /node:undici/);
});

test("failed server does not block other servers", async () => {
  const host = createMcpClientHost({
    loadSdk: async () => {
      throw new Error("sdk missing");
    },
  });
  const listed = await host.listTools([fakeServer("a"), fakeServer("b")]);
  assert.equal(listed.tools.length, 0);
  assert.equal(listed.statuses[0].status, "error");
  assert.equal(listed.statuses[1].status, "error");
});

test("callTool returns text content and connection errors", async () => {
  const fake = createFakeSdk();
  const host = createMcpClientHost({ loadSdk: fake.loadSdk });
  const ok = await host.callTool(fakeServer(), "search", { q: "astro" });
  assert.equal(ok.ok, true);
  assert.equal(ok.result, "hello from mcp");
  assert.deepEqual(fake.calls.at(-1).callTool, { name: "search", arguments: { q: "astro" } });

  const broken = createMcpClientHost({
    loadSdk: createFakeSdk({ connectError: "boom" }).loadSdk,
  });
  const failed = await broken.callTool(fakeServer(), "search", {});
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom/);
});

test("pruneServers closes removed or changed connections without reconnecting", async () => {
  const fake = createFakeSdk();
  const host = createMcpClientHost({ loadSdk: fake.loadSdk });
  await host.listTools([fakeServer("docs")]);
  assert.equal(host.getStatus("docs").status, "connected");
  await host.pruneServers([]);
  assert.equal(host.getStatus("docs").status, "idle");
});

test("serializeToolResult prefers structured content and surfaces isError", () => {
  assert.deepEqual(serializeToolResult({
    content: [{ type: "text", text: "ignored" }],
    structuredContent: { hits: 2 },
  }), { ok: true, result: { hits: 2 } });
  assert.deepEqual(serializeToolResult({
    isError: true,
    content: [{ type: "text", text: "nope" }],
  }), { ok: false, error: "nope" });
});
