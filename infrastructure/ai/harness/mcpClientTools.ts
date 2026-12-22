import { tool } from 'ai';
import { z } from 'zod';
import {
  buildMcpClientToolName,
  isMcpClientToolName,
} from '../../../domain/mcpClientConfig';
import type { NetcattyBridge } from '../cattyAgent/executor';
import { fitLargeToolResultForModel } from './toolResultFitting';
import type { ToolOutputStore } from './toolOutputStore';

export { isMcpClientToolName };

export type McpClientToolsBundle = {
  tools: Record<string, ReturnType<typeof createMcpClientTool>>;
  serverNames: string[];
};

export type McpClientToolSpec = {
  serverName: string;
  toolName: string;
  description: string;
  inputSchema?: unknown;
};

export function jsonSchemaToZod(schema: unknown): z.ZodTypeAny {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return z.object({});
  }
  const record = schema as Record<string, unknown>;
  const type = record.type;
  if (type === 'string') return z.string();
  if (type === 'number' || type === 'integer') return z.number();
  if (type === 'boolean') return z.boolean();
  if (type === 'array') return z.array(jsonSchemaToZod(record.items));
  if (type === 'object' || record.properties) {
    const props = (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties))
      ? record.properties as Record<string, unknown>
      : {};
    const required = new Set(Array.isArray(record.required) ? record.required.map(String) : []);
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, prop] of Object.entries(props)) {
      let field = jsonSchemaToZod(prop);
      const description = prop && typeof prop === 'object' && !Array.isArray(prop)
        ? (prop as { description?: unknown }).description
        : undefined;
      if (typeof description === 'string' && description.trim()) {
        field = field.describe(description);
      }
      shape[key] = required.has(key) ? field : field.optional();
    }
    return z.object(shape);
  }
  return z.unknown();
}

function describeMcpTool(spec: McpClientToolSpec): string {
  const description = spec.description?.trim() || spec.toolName;
  return `[MCP: ${spec.serverName}] ${description}`;
}

export function createMcpClientTool(
  spec: McpClientToolSpec,
  bridge: NetcattyBridge,
  options?: {
    chatSessionId?: string;
    toolOutputStore?: ToolOutputStore;
  },
) {
  return tool({
    description: describeMcpTool(spec),
    inputSchema: jsonSchemaToZod(spec.inputSchema),
    execute: async (args) => {
      if (!bridge.aiMcpClientCallTool) {
        return { error: 'MCP client bridge is unavailable.' };
      }
      const result = await bridge.aiMcpClientCallTool(
        spec.serverName,
        spec.toolName,
        (args && typeof args === 'object') ? args as Record<string, unknown> : {},
      );
      if (!result || result.ok === false) {
        return { error: result?.error || `MCP tool "${spec.toolName}" failed.` };
      }
      return fitLargeToolResultForModel({
        result: result.result,
        capabilityId: `mcp.client.${spec.serverName}`,
        chatSessionId: options?.chatSessionId,
        toolOutputStore: options?.toolOutputStore,
      });
    },
  });
}

export async function createMcpClientTools(
  bridge: NetcattyBridge,
  options?: {
    chatSessionId?: string;
    toolOutputStore?: ToolOutputStore;
  },
): Promise<McpClientToolsBundle> {
  const empty: McpClientToolsBundle = { tools: {}, serverNames: [] };
  if (!bridge.aiMcpClientListTools) return empty;
  try {
    const listed = await bridge.aiMcpClientListTools();
    if (!listed?.ok || !Array.isArray(listed.tools)) return empty;
    const tools: McpClientToolsBundle['tools'] = {};
    const serverNames = new Set<string>();
    for (const spec of listed.tools) {
      if (!spec?.serverName || !spec?.toolName) continue;
      const toolName = buildMcpClientToolName(spec.serverName, spec.toolName);
      tools[toolName] = createMcpClientTool(spec, bridge, options);
      serverNames.add(spec.serverName);
    }
    return { tools, serverNames: [...serverNames] };
  } catch {
    return empty;
  }
}
