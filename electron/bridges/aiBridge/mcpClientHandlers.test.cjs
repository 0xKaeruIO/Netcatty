const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { registerMcpClientHandlers } = require("./mcpClientHandlers.cjs");

function createIpcMainStub() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
}

test("mcp client handlers save visual adds as standard mcp.json", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "netcatty-mcp-handlers-"));
  const userDataDir = path.join(rootDir, "userData");
  const ipcMain = createIpcMainStub();
  const host = {
    pruneServers: async () => {},
    closeConnection: async () => {},
    getStatus: () => ({ status: "idle", error: null, toolCount: 0 }),
    testServer: async (server) => ({
      name: server.name,
      url: server.url,
      status: "connected",
      error: null,
      toolCount: 1,
      tools: [{ serverName: server.name, toolName: "search", description: "Search", inputSchema: { type: "object" } }],
    }),
    listTools: async () => ({ tools: [], statuses: [] }),
    callTool: async () => ({ ok: true, result: "ok" }),
  };

  registerMcpClientHandlers({
    ipcMain,
    validateSenderOrSettings: () => true,
    validateSender: () => true,
    electronModule: { app: { getPath: (key) => (key === "userData" ? userDataDir : "") } },
    mcpClientHost: host,
  });

  try {
    const upsert = ipcMain.handlers.get("netcatty:ai:mcp-client:upsert");
    const result = await upsert({}, {
      server: {
        name: "Astro docs",
        url: "https://mcp.docs.astro.build/mcp",
        headers: { Authorization: "Bearer x" },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.servers[0].name, "Astro docs");
    const raw = JSON.parse(await fs.readFile(result.filePath, "utf8"));
    assert.deepEqual(raw, {
      mcpServers: {
        "Astro docs": {
          type: "http",
          url: "https://mcp.docs.astro.build/mcp",
          headers: { Authorization: "Bearer x" },
        },
      },
    });
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
