import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { createMcpClientTools, jsonSchemaToZod } from './mcpClientTools';
import type { NetcattyBridge } from '../cattyAgent/executor';

describe('mcpClientTools', () => {
  it('converts object JSON schema to zod', () => {
    const schema = jsonSchemaToZod({
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        limit: { type: 'number' },
      },
      required: ['query'],
    }) as z.ZodObject<Record<string, z.ZodTypeAny>>;
    assert.equal(schema.parse({ query: 'astro' }).query, 'astro');
    assert.equal(schema.safeParse({}).success, false);
  });

  it('wraps listed MCP tools with prefixed names', async () => {
    const calls: Array<{ serverName: string; toolName: string; args?: Record<string, unknown> }> = [];
    const bridge = {
      aiMcpClientListTools: async () => ({
        ok: true,
        tools: [
          {
            serverName: 'Astro docs',
            toolName: 'search_docs',
            description: 'Search Astro docs',
            inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
          },
        ],
      }),
      aiMcpClientCallTool: async (serverName: string, toolName: string, args?: Record<string, unknown>) => {
        calls.push({ serverName, toolName, args });
        return { ok: true, result: { hits: 1 } };
      },
    } as unknown as NetcattyBridge;

    const bundle = await createMcpClientTools(bridge);
    assert.deepEqual(bundle.serverNames, ['Astro docs']);
    const tool = bundle.tools.mcp_astro_docs__search_docs;
    assert.ok(tool);
    const result = await tool.execute?.(
      { query: 'routing' },
      { toolCallId: 't1', messages: [] } as unknown as Parameters<NonNullable<typeof tool.execute>>[1],
    );
    assert.deepEqual(result, { hits: 1 });
    assert.deepEqual(calls, [{
      serverName: 'Astro docs',
      toolName: 'search_docs',
      args: { query: 'routing' },
    }]);
  });

  it('returns empty tools when listing fails', async () => {
    const bundle = await createMcpClientTools({
      aiMcpClientListTools: async () => ({ ok: false, error: 'nope' }),
    } as unknown as NetcattyBridge);
    assert.deepEqual(bundle.tools, {});
    assert.deepEqual(bundle.serverNames, []);
  });
});
