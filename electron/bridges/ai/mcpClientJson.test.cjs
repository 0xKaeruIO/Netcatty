const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  parseMcpJsonText,
  readMcpJsonState,
  saveHttpMcpServers,
} = require("./mcpClientJson.cjs");

test("parseMcpJsonText normalizes HTTP entries to standard mcp.json", () => {
  const parsed = parseMcpJsonText(JSON.stringify({
    servers: {
      docs: { type: "streamable-http", url: "https://mcp.docs.astro.build/mcp" },
    },
  }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.document.mcpServers.docs, {
    type: "http",
    url: "https://mcp.docs.astro.build/mcp",
  });
});

test("read and save mcp.json under userData", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "netcatty-mcp-json-"));
  const userDataDir = path.join(rootDir, "userData");
  const electronApp = { getPath: (key) => (key === "userData" ? userDataDir : "") };
  try {
    const empty = await readMcpJsonState(electronApp);
    assert.equal(empty.exists, false);
    assert.deepEqual(empty.document, { mcpServers: {} });

    await saveHttpMcpServers(electronApp, [
      { name: "Astro docs", url: "https://mcp.docs.astro.build/mcp", headers: {}, skipTLSVerify: false },
    ], {});

    const saved = await readMcpJsonState(electronApp);
    assert.equal(saved.exists, true);
    assert.deepEqual(saved.document.mcpServers["Astro docs"], {
      type: "http",
      url: "https://mcp.docs.astro.build/mcp",
    });
    const raw = await fs.readFile(saved.filePath, "utf8");
    assert.match(raw, /"mcpServers"/);
    assert.match(raw, /"type": "http"/);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("save preserves existing stdio entries", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "netcatty-mcp-json-"));
  const userDataDir = path.join(rootDir, "userData");
  const electronApp = { getPath: (key) => (key === "userData" ? userDataDir : "") };
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    await fs.writeFile(path.join(userDataDir, "mcp.json"), JSON.stringify({
      mcpServers: {
        local: { command: "npx", args: ["-y", "foo"] },
      },
    }, null, 2), "utf8");

    const state = await readMcpJsonState(electronApp);
    await saveHttpMcpServers(electronApp, [
      { name: "remote", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" }, skipTLSVerify: false },
    ], state.preservedEntries);

    const saved = await readMcpJsonState(electronApp);
    assert.equal(saved.document.mcpServers.local.command, "npx");
    assert.deepEqual(saved.document.mcpServers.remote, {
      type: "http",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer x" },
    });
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
