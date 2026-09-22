import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMcpClientToolName,
  isMcpClientToolName,
  mergeHttpMcpServers,
  normalizeHttpMcpServer,
  parseMcpJsonText,
  serializeHttpMcpServer,
  serializeMcpJsonDocument,
} from './mcpClientConfig';

describe('mcpClientConfig', () => {
  it('parses Cursor/Claude HTTP mcp.json and always serializes type=http', () => {
    const parsed = parseMcpJsonText(JSON.stringify({
      mcpServers: {
        'Astro docs': {
          type: 'http',
          url: 'https://mcp.docs.astro.build/mcp',
        },
        cursorStyle: {
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer tok' },
        },
      },
    }));

    assert.equal(parsed.ok, true);
    assert.equal(parsed.servers.length, 2);
    assert.deepEqual(parsed.document.mcpServers['Astro docs'], {
      type: 'http',
      url: 'https://mcp.docs.astro.build/mcp',
    });
    assert.deepEqual(parsed.document.mcpServers.cursorStyle, {
      type: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('accepts streamable-http and VS Code servers key', () => {
    const parsed = parseMcpJsonText(JSON.stringify({
      servers: {
        docs: {
          type: 'streamable-http',
          url: 'https://mcp.docs.astro.build/mcp',
        },
      },
    }));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.servers[0]?.name, 'docs');
    assert.equal((parsed.document.mcpServers.docs as { type: string }).type, 'http');
  });

  it('skips stdio entries but preserves them when serializing around HTTP servers', () => {
    const parsed = parseMcpJsonText(JSON.stringify({
      mcpServers: {
        local: { command: 'npx', args: ['-y', 'foo'] },
        remote: { type: 'http', url: 'https://example.com/mcp' },
      },
    }));
    assert.equal(parsed.servers.length, 1);
    assert.equal(parsed.skipped[0]?.name, 'local');
    assert.match(parsed.skipped[0]?.reason || '', /stdio/i);
    const serialized = serializeMcpJsonDocument(parsed.servers, parsed.preservedEntries);
    assert.equal((serialized.mcpServers.local as { command?: string }).command, 'npx');
    assert.deepEqual(serialized.mcpServers.remote, {
      type: 'http',
      url: 'https://example.com/mcp',
    });
  });

  it('rejects non-http URLs and invalid JSON', () => {
    const badUrl = normalizeHttpMcpServer('x', { type: 'http', url: 'file:///tmp/mcp' });
    assert.equal(badUrl.ok, false);
    const invalid = parseMcpJsonText('{');
    assert.equal(invalid.ok, false);
    assert.match(invalid.errors[0] || '', /JSON/i);
  });

  it('keeps skipTLSVerify only when true', () => {
    const server = normalizeHttpMcpServer('internal', {
      type: 'http',
      url: 'https://mcp.internal.example/mcp',
      skipTLSVerify: true,
    });
    assert.equal(server.ok, true);
    if (server.ok) {
      assert.equal(server.server.skipTLSVerify, true);
      assert.deepEqual(serializeHttpMcpServer(server.server), {
        type: 'http',
        url: 'https://mcp.internal.example/mcp',
        skipTLSVerify: true,
      });
    }
  });

  it('prefixes Catty tool names and can recognize them', () => {
    const name = buildMcpClientToolName('Astro docs', 'search_docs');
    assert.equal(name, 'mcp_astro_docs__search_docs');
    assert.equal(isMcpClientToolName(name), true);
    assert.equal(isMcpClientToolName('sftp_read'), false);
  });

  it('merges imported HTTP servers by name', () => {
    const merged = mergeHttpMcpServers(
      [{ name: 'a', url: 'https://a.example/mcp', headers: {}, skipTLSVerify: false }],
      [{ name: 'a', url: 'https://a2.example/mcp', headers: { X: '1' }, skipTLSVerify: false }],
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.url, 'https://a2.example/mcp');
    assert.equal(merged[0]?.headers.X, '1');
  });
});
