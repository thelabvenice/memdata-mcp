#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerVault } from './vault.js';

const key = process.env.MEMDATA_API_KEY?.trim();
if (!key) {
  console.error('Set MEMDATA_API_KEY through your secret manager.');
  process.exit(1);
}

// The only override is a loopback origin for isolated integration tests.
const origin = process.env.MEMDATA_API_URL ?? 'https://memdata.ai';
if (origin !== 'https://memdata.ai' && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) {
  console.error('Invalid MEMDATA_API_URL. Omit it to use MemData.');
  process.exit(1);
}

const server = new McpServer({ name: 'memdata', version: '2.0.0' });
registerVault(server, async (path, body) => {
  const response = await fetch(origin + path, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`API error (${response.status})`);
  }
  return response.json();
});

server.connect(new StdioServerTransport()).catch(() => {
  console.error('Could not start the MemData MCP server.');
  process.exit(1);
});
