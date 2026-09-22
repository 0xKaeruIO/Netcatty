"use strict";

const fsPromises = require("node:fs/promises");
const path = require("node:path");

const MCP_JSON_FILE_NAME = "mcp.json";
const HTTP_TYPES = new Set(["http", "streamable-http", "streamablehttp", "streamable_http"]);

function getMcpJsonPath(electronApp, overrideDir) {
  if (typeof overrideDir === "string" && overrideDir.trim()) {
    return path.join(overrideDir, MCP_JSON_FILE_NAME);
  }
  const userDataDir = electronApp?.getPath?.("userData");
  if (!userDataDir) {
    throw new Error("Electron app userData path is unavailable.");
  }
  return path.join(userDataDir, MCP_JSON_FILE_NAME);
}

function isHttpMcpTransportType(type) {
  if (type == null || type === "") return true;
  return HTTP_TYPES.has(String(type).trim().toLowerCase());
}

function sanitizeMcpHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return out;
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = String(rawKey).trim();
    if (!key || rawValue == null) continue;
    out[key] = String(rawValue);
  }
  return out;
}

function extractServersMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.mcpServers && typeof value.mcpServers === "object" && !Array.isArray(value.mcpServers)) {
    return value.mcpServers;
  }
  if (value.servers && typeof value.servers === "object" && !Array.isArray(value.servers)) {
    return value.servers;
  }
  return {};
}

function classifyMcpServerEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { kind: "invalid", reason: "Server entry must be an object." };
  }
  const hasCommand = typeof entry.command === "string" && entry.command.trim().length > 0;
  const hasArgs = Array.isArray(entry.args);
  if (hasCommand || hasArgs) {
    return { kind: "stdio", reason: "Local stdio MCP servers are not supported yet." };
  }
  const type = entry.type == null ? "" : String(entry.type).trim();
  const lowered = type.toLowerCase();
  if (lowered === "sse" || lowered === "ws") {
    return { kind: "unsupported", reason: `Transport "${type}" is not supported yet.` };
  }
  if (typeof entry.url === "string" && entry.url.trim()) {
    if (isHttpMcpTransportType(type)) return { kind: "http" };
    return { kind: "unsupported", reason: `Transport "${type}" is not supported yet.` };
  }
  return { kind: "invalid", reason: "HTTP MCP server requires a url." };
}

function normalizeHttpMcpServer(name, entry) {
  const trimmedName = String(name || "").trim();
  if (!trimmedName) return { ok: false, error: "Server name is required." };
  const classified = classifyMcpServerEntry(entry);
  if (classified.kind !== "http") {
    return { ok: false, error: classified.reason || "Unsupported MCP server entry." };
  }
  const rawUrl = String(entry.url).trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `Invalid URL for "${trimmedName}".` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `URL for "${trimmedName}" must be http or https.` };
  }
  return {
    ok: true,
    server: {
      name: trimmedName,
      url: rawUrl,
      headers: sanitizeMcpHeaders(entry.headers),
      skipTLSVerify: entry.skipTLSVerify === true,
    },
  };
}

function serializeHttpMcpServer(server) {
  const entry = { type: "http", url: server.url };
  if (server.headers && Object.keys(server.headers).length > 0) {
    entry.headers = { ...server.headers };
  }
  if (server.skipTLSVerify) entry.skipTLSVerify = true;
  return entry;
}

function serializeMcpJsonDocument(servers, preservedEntries = {}) {
  const mcpServers = { ...preservedEntries };
  for (const server of servers) {
    mcpServers[server.name] = serializeHttpMcpServer(server);
  }
  return { mcpServers };
}

function parseMcpJsonValue(value) {
  const skipped = [];
  const servers = [];
  const preservedEntries = {};
  const serversMap = extractServersMap(value);
  if (serversMap == null) {
    return {
      ok: false,
      document: { mcpServers: {} },
      servers: [],
      preservedEntries: {},
      skipped: [],
      errors: ["MCP config must be a JSON object with mcpServers."],
    };
  }
  for (const [rawName, entry] of Object.entries(serversMap)) {
    const name = String(rawName).trim();
    if (!name) {
      skipped.push({ name: String(rawName), reason: "Server name is required." });
      continue;
    }
    const classified = classifyMcpServerEntry(entry);
    if (classified.kind === "http") {
      const normalized = normalizeHttpMcpServer(name, entry);
      if (normalized.ok) servers.push(normalized.server);
      else skipped.push({ name, reason: normalized.error });
      continue;
    }
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      preservedEntries[name] = { ...entry };
    }
    skipped.push({ name, reason: classified.reason || "Unsupported MCP server entry." });
  }
  return {
    ok: true,
    document: serializeMcpJsonDocument(servers, preservedEntries),
    servers,
    preservedEntries,
    skipped,
    errors: [],
  };
}

function parseMcpJsonText(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return {
      ok: true,
      document: { mcpServers: {} },
      servers: [],
      preservedEntries: {},
      skipped: [],
      errors: [],
    };
  }
  let value;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      document: { mcpServers: {} },
      servers: [],
      preservedEntries: {},
      skipped: [],
      errors: ["Invalid JSON."],
    };
  }
  return parseMcpJsonValue(value);
}

function mergeHttpMcpServers(existing, incoming) {
  const byName = new Map();
  for (const server of existing || []) byName.set(server.name, server);
  for (const server of incoming || []) byName.set(server.name, server);
  return [...byName.values()];
}

async function readMcpJsonState(electronApp, options = {}) {
  const filePath = getMcpJsonPath(electronApp, options.userDataDir);
  let text = "";
  try {
    text = await fsPromises.readFile(filePath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      return {
        ok: true,
        filePath,
        exists: false,
        ...parseMcpJsonText(""),
      };
    }
    throw err;
  }
  return {
    ok: true,
    filePath,
    exists: true,
    ...parseMcpJsonText(text),
  };
}

async function writeMcpJsonDocument(electronApp, document, options = {}) {
  const filePath = getMcpJsonPath(electronApp, options.userDataDir);
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  const body = `${JSON.stringify(document, null, 2)}\n`;
  await fsPromises.writeFile(filePath, body, "utf8");
  return filePath;
}

async function saveHttpMcpServers(electronApp, servers, preservedEntries, options = {}) {
  const document = serializeMcpJsonDocument(servers, preservedEntries);
  const filePath = await writeMcpJsonDocument(electronApp, document, options);
  return { filePath, document };
}

module.exports = {
  MCP_JSON_FILE_NAME,
  classifyMcpServerEntry,
  getMcpJsonPath,
  mergeHttpMcpServers,
  normalizeHttpMcpServer,
  parseMcpJsonText,
  parseMcpJsonValue,
  readMcpJsonState,
  saveHttpMcpServers,
  sanitizeMcpHeaders,
  serializeHttpMcpServer,
  serializeMcpJsonDocument,
  writeMcpJsonDocument,
};
