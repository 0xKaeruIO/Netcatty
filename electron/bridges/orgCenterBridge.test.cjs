const test = require("node:test");
const assert = require("node:assert/strict");
const { Agent } = require("undici");
const { normalizeBaseUrl, registerHandlers } = require("./orgCenterBridge.cjs");

test("normalizeBaseUrl strips trailing slashes and rejects non-http", () => {
  assert.equal(normalizeBaseUrl("http://ops.example.com:4780/"), "http://ops.example.com:4780");
  assert.throws(() => normalizeBaseUrl("ftp://ops.example.com"), /http or https/);
  assert.throws(() => normalizeBaseUrl("not-a-url"), /Invalid/);
});

test("org center HTTPS fetch skips certificate verification only when requested", async () => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    seen.push(init);
    return {
      ok: true,
      json: async () => ({ name: "Ops", version: 1, center: { id: "c", name: "Ops" }, hosts: [] }),
    };
  };
  try {
    const ipcMain = {
      handle(channel, fn) {
        this[channel] = fn;
      },
    };
    registerHandlers(ipcMain);
    await ipcMain["netcatty:orgCenter:health"]({}, {
      url: "https://center.local",
      skipTlsVerify: true,
    });
    assert.ok(seen[0].dispatcher instanceof Agent);
    await ipcMain["netcatty:orgCenter:fetchCatalog"]({}, {
      url: "https://center.local",
      apiKey: "ncc_test",
    });
    assert.equal(seen[1].dispatcher, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("org center updateHost PUTs the host id and snapshot", async () => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return {
      ok: true,
      json: async () => ({ host: { id: "h1", label: "edge-1" } }),
    };
  };
  try {
    const ipcMain = {
      handle(channel, fn) {
        this[channel] = fn;
      },
    };
    registerHandlers(ipcMain);
    const result = await ipcMain["netcatty:orgCenter:updateHost"]({}, {
      url: "https://center.local",
      apiKey: "ncc_test",
      hostId: "h1",
      host: { label: "edge-1", iconMode: "custom" },
    });
    assert.equal(result.host.id, "h1");
    assert.equal(seen[0].url, "https://center.local/api/v1/hosts/h1");
    assert.equal(seen[0].init.method, "PUT");
    assert.equal(seen[0].init.headers.Authorization, "Bearer ncc_test");
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      label: "edge-1",
      iconMode: "custom",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("org center createHost posts JSON with the bearer key", async () => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return {
      ok: true,
      json: async () => ({ host: { id: "h1", label: "edge-1" } }),
    };
  };
  try {
    const ipcMain = {
      handle(channel, fn) {
        this[channel] = fn;
      },
    };
    registerHandlers(ipcMain);
    const result = await ipcMain["netcatty:orgCenter:createHost"]({}, {
      url: "https://center.local/",
      apiKey: "ncc_test",
      host: { label: "edge-1", hostname: "10.0.3.7", group: "production/edge" },
    });
    assert.equal(result.host.id, "h1");
    assert.equal(seen[0].url, "https://center.local/api/v1/hosts");
    assert.equal(seen[0].init.method, "POST");
    assert.equal(seen[0].init.headers.Authorization, "Bearer ncc_test");
    assert.equal(seen[0].init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      label: "edge-1",
      hostname: "10.0.3.7",
      group: "production/edge",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
