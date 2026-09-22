"use strict";

const {
  mergeHttpMcpServers,
  normalizeHttpMcpServer,
  parseMcpJsonText,
  readMcpJsonState,
  saveHttpMcpServers,
} = require("../ai/mcpClientJson.cjs");
const { createMcpClientHost } = require("../ai/mcpClientHost.cjs");

function publicServer(server, status) {
  return {
    name: server.name,
    url: server.url,
    headers: server.headers || {},
    skipTLSVerify: server.skipTLSVerify === true,
    status: status?.status || "idle",
    error: status?.error || null,
    toolCount: status?.toolCount || 0,
  };
}

function registerMcpClientHandlers(ctx) {
  const host = ctx.mcpClientHost || createMcpClientHost();
  ctx.mcpClientHost = host;

  async function loadState() {
    return readMcpJsonState(ctx.electronModule?.app);
  }

  async function persist(servers, preservedEntries) {
    const saved = await saveHttpMcpServers(ctx.electronModule?.app, servers, preservedEntries);
    await host.pruneServers(servers);
    return saved;
  }

  function toPublicState(state, extra = {}) {
    return {
      ok: true,
      filePath: state.filePath,
      document: state.document || extra.document,
      servers: (state.servers || []).map((server) => publicServer(server, host.getStatus(server.name))),
      skipped: state.skipped || [],
      errors: state.errors || [],
      ...extra,
    };
  }

  ctx.ipcMain.handle("netcatty:ai:mcp-client:get", async (event) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const state = await loadState();
      return toPublicState(state);
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:open", async (event) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const state = await loadState();
      if (!state.exists) {
        await persist(state.servers, state.preservedEntries);
      }
      const latest = await loadState();
      const openResult = await ctx.electronModule?.shell?.openPath?.(latest.filePath);
      return {
        ...toPublicState(latest),
        ok: !openResult,
        error: openResult || undefined,
      };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:upsert", async (event, { server } = {}) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const normalized = normalizeHttpMcpServer(server?.name, {
        type: "http",
        url: server?.url,
        headers: server?.headers,
        skipTLSVerify: server?.skipTLSVerify,
      });
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const state = await loadState();
      const previousName = typeof server?.previousName === "string" ? server.previousName.trim() : "";
      const remaining = state.servers.filter((item) => {
        if (item.name === normalized.server.name) return false;
        if (previousName && item.name === previousName) return false;
        return true;
      });
      const preservedEntries = { ...state.preservedEntries };
      if (previousName && previousName !== normalized.server.name) {
        delete preservedEntries[previousName];
      }
      const servers = [...remaining, normalized.server];
      const saved = await persist(servers, preservedEntries);
      return toPublicState({
        ...state,
        filePath: saved.filePath,
        document: saved.document,
        servers,
        preservedEntries,
        skipped: [],
        errors: [],
      });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:remove", async (event, { name } = {}) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const trimmed = String(name || "").trim();
      if (!trimmed) return { ok: false, error: "Server name is required." };
      const state = await loadState();
      const servers = state.servers.filter((item) => item.name !== trimmed);
      const preservedEntries = { ...state.preservedEntries };
      delete preservedEntries[trimmed];
      const saved = await persist(servers, preservedEntries);
      await host.closeConnection(trimmed);
      return toPublicState({
        ...state,
        filePath: saved.filePath,
        document: saved.document,
        servers,
        preservedEntries,
        skipped: [],
        errors: [],
      });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:import", async (event, { text } = {}) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const incoming = parseMcpJsonText(text);
      if (!incoming.ok) {
        return { ok: false, error: incoming.errors[0] || "Invalid MCP config.", errors: incoming.errors };
      }
      const state = await loadState();
      const servers = mergeHttpMcpServers(state.servers, incoming.servers);
      const preservedEntries = { ...state.preservedEntries, ...incoming.preservedEntries };
      const saved = await persist(servers, preservedEntries);
      return toPublicState({
        filePath: saved.filePath,
        document: saved.document,
        servers,
        preservedEntries,
        skipped: incoming.skipped,
        errors: incoming.errors,
      });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:test", async (event, { name } = {}) => {
    if (!ctx.validateSenderOrSettings(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const trimmed = String(name || "").trim();
      const state = await loadState();
      const server = state.servers.find((item) => item.name === trimmed);
      if (!server) return { ok: false, error: `MCP server "${trimmed}" was not found.` };
      const result = await host.testServer(server);
      return {
        ok: result.status === "connected",
        error: result.error || undefined,
        ...result,
      };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:list-tools", async (event) => {
    if (!ctx.validateSender(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const state = await loadState();
      const listed = await host.listTools(state.servers);
      return { ok: true, tools: listed.tools, statuses: listed.statuses };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), tools: [], statuses: [] };
    }
  });

  ctx.ipcMain.handle("netcatty:ai:mcp-client:call-tool", async (event, { serverName, toolName, args } = {}) => {
    if (!ctx.validateSender(event)) return { ok: false, error: "Unauthorized IPC sender" };
    try {
      const state = await loadState();
      const server = state.servers.find((item) => item.name === String(serverName || "").trim());
      if (!server) return { ok: false, error: `MCP server "${serverName}" was not found.` };
      const trimmedTool = String(toolName || "").trim();
      if (!trimmedTool) return { ok: false, error: "Tool name is required." };
      return host.callTool(server, trimmedTool, args);
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  return host;
}

module.exports = { registerMcpClientHandlers };
