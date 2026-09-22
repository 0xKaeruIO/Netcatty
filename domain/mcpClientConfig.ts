export type HttpMcpServerEntry = {
  type: 'http';
  url: string;
  headers?: Record<string, string>;
  skipTLSVerify?: boolean;
};

export type NormalizedHttpMcpServer = {
  name: string;
  url: string;
  headers: Record<string, string>;
  skipTLSVerify: boolean;
};

export type McpJsonDocument = {
  mcpServers: Record<string, HttpMcpServerEntry | Record<string, unknown>>;
};

export type SkippedMcpServer = {
  name: string;
  reason: string;
};

export type ParseMcpJsonResult = {
  ok: boolean;
  document: McpJsonDocument;
  servers: NormalizedHttpMcpServer[];
  preservedEntries: Record<string, Record<string, unknown>>;
  skipped: SkippedMcpServer[];
  errors: string[];
};

export const MCP_CLIENT_TOOL_PREFIX = 'mcp_';
export const MCP_CLIENT_TOOL_SEPARATOR = '__';

const HTTP_TYPES = new Set(['http', 'streamable-http', 'streamablehttp', 'streamable_http']);

export function isHttpMcpTransportType(type: unknown): boolean {
  if (type == null || type === '') return true;
  return HTTP_TYPES.has(String(type).trim().toLowerCase());
}

export function slugifyMcpServerName(name: string): string {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return slug || 'server';
}

export function buildMcpClientToolName(serverName: string, toolName: string): string {
  const tool = String(toolName || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  return `${MCP_CLIENT_TOOL_PREFIX}${slugifyMcpServerName(serverName)}${MCP_CLIENT_TOOL_SEPARATOR}${tool || 'tool'}`;
}

export function isMcpClientToolName(toolName: string): boolean {
  return toolName.startsWith(MCP_CLIENT_TOOL_PREFIX) && toolName.includes(MCP_CLIENT_TOOL_SEPARATOR);
}

export function parseMcpClientToolName(toolName: string): { serverSlug: string; toolName: string } | null {
  if (!isMcpClientToolName(toolName)) return null;
  const rest = toolName.slice(MCP_CLIENT_TOOL_PREFIX.length);
  const sep = rest.indexOf(MCP_CLIENT_TOOL_SEPARATOR);
  if (sep <= 0) return null;
  return {
    serverSlug: rest.slice(0, sep),
    toolName: rest.slice(sep + MCP_CLIENT_TOOL_SEPARATOR.length),
  };
}

export function sanitizeMcpHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return out;
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = String(rawKey).trim();
    if (!key || rawValue == null) continue;
    out[key] = String(rawValue);
  }
  return out;
}

export function serializeHttpMcpServer(server: NormalizedHttpMcpServer): HttpMcpServerEntry {
  const entry: HttpMcpServerEntry = {
    type: 'http',
    url: server.url,
  };
  if (Object.keys(server.headers).length > 0) {
    entry.headers = { ...server.headers };
  }
  if (server.skipTLSVerify) {
    entry.skipTLSVerify = true;
  }
  return entry;
}

export function serializeMcpJsonDocument(
  servers: NormalizedHttpMcpServer[],
  preservedEntries: Record<string, Record<string, unknown>> = {},
): McpJsonDocument {
  const mcpServers: Record<string, HttpMcpServerEntry | Record<string, unknown>> = {
    ...preservedEntries,
  };
  for (const server of servers) {
    mcpServers[server.name] = serializeHttpMcpServer(server);
  }
  return { mcpServers };
}

function extractServersMap(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.mcpServers && typeof record.mcpServers === 'object' && !Array.isArray(record.mcpServers)) {
    return record.mcpServers as Record<string, unknown>;
  }
  if (record.servers && typeof record.servers === 'object' && !Array.isArray(record.servers)) {
    return record.servers as Record<string, unknown>;
  }
  return {};
}

export function classifyMcpServerEntry(entry: unknown): { kind: 'http' | 'stdio' | 'unsupported' | 'invalid'; reason?: string } {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { kind: 'invalid', reason: 'Server entry must be an object.' };
  }
  const record = entry as Record<string, unknown>;
  const hasCommand = typeof record.command === 'string' && record.command.trim().length > 0;
  const hasArgs = Array.isArray(record.args);
  if (hasCommand || hasArgs) {
    return { kind: 'stdio', reason: 'Local stdio MCP servers are not supported yet.' };
  }
  const type = record.type == null ? '' : String(record.type).trim();
  const lowered = type.toLowerCase();
  if (lowered === 'sse' || lowered === 'ws') {
    return { kind: 'unsupported', reason: `Transport "${type}" is not supported yet.` };
  }
  if (typeof record.url === 'string' && record.url.trim()) {
    if (isHttpMcpTransportType(type)) return { kind: 'http' };
    return { kind: 'unsupported', reason: `Transport "${type}" is not supported yet.` };
  }
  return { kind: 'invalid', reason: 'HTTP MCP server requires a url.' };
}

export function normalizeHttpMcpServer(
  name: string,
  entry: unknown,
): { ok: true; server: NormalizedHttpMcpServer } | { ok: false; error: string } {
  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    return { ok: false, error: 'Server name is required.' };
  }
  const classified = classifyMcpServerEntry(entry);
  if (classified.kind !== 'http') {
    return { ok: false, error: classified.reason || 'Unsupported MCP server entry.' };
  }
  const record = entry as Record<string, unknown>;
  const rawUrl = String(record.url).trim();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `Invalid URL for "${trimmedName}".` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `URL for "${trimmedName}" must be http or https.` };
  }
  return {
    ok: true,
    server: {
      name: trimmedName,
      url: rawUrl,
      headers: sanitizeMcpHeaders(record.headers),
      skipTLSVerify: record.skipTLSVerify === true,
    },
  };
}

export function parseMcpJsonValue(value: unknown): ParseMcpJsonResult {
  const errors: string[] = [];
  const skipped: SkippedMcpServer[] = [];
  const servers: NormalizedHttpMcpServer[] = [];
  const preservedEntries: Record<string, Record<string, unknown>> = {};

  const serversMap = extractServersMap(value);
  if (serversMap == null) {
    return {
      ok: false,
      document: { mcpServers: {} },
      servers: [],
      preservedEntries: {},
      skipped: [],
      errors: ['MCP config must be a JSON object with mcpServers.'],
    };
  }

  for (const [rawName, entry] of Object.entries(serversMap)) {
    const name = String(rawName).trim();
    if (!name) {
      skipped.push({ name: String(rawName), reason: 'Server name is required.' });
      continue;
    }
    const classified = classifyMcpServerEntry(entry);
    if (classified.kind === 'http') {
      const normalized = normalizeHttpMcpServer(name, entry);
      if (normalized.ok) {
        servers.push(normalized.server);
      } else {
        skipped.push({ name, reason: normalized.error });
      }
      continue;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      preservedEntries[name] = { ...(entry as Record<string, unknown>) };
    }
    skipped.push({
      name,
      reason: classified.reason || 'Unsupported MCP server entry.',
    });
  }

  const document = serializeMcpJsonDocument(servers, preservedEntries);
  return {
    ok: errors.length === 0,
    document,
    servers,
    preservedEntries,
    skipped,
    errors,
  };
}

export function parseMcpJsonText(text: string): ParseMcpJsonResult {
  const trimmed = String(text || '').trim();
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
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      document: { mcpServers: {} },
      servers: [],
      preservedEntries: {},
      skipped: [],
      errors: ['Invalid JSON.'],
    };
  }
  return parseMcpJsonValue(value);
}

export function mergeHttpMcpServers(
  existing: NormalizedHttpMcpServer[],
  incoming: NormalizedHttpMcpServer[],
): NormalizedHttpMcpServer[] {
  const byName = new Map<string, NormalizedHttpMcpServer>();
  for (const server of existing) byName.set(server.name, server);
  for (const server of incoming) byName.set(server.name, server);
  return [...byName.values()];
}
