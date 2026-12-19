import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';

test('stdio uses bearer auth and never follows redirects or exposes error payloads', async () => {
  const secret = randomUUID(), marker = randomUUID();
  const requests = [];
  let status;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push([req.method, req.url, req.headers.authorization === `Bearer ${secret}`, body]);
    if (status === 307 && req.url !== '/redirect') res.setHeader('Location', '/redirect');
    res.writeHead(status).end(marker);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new Client({ name: 'failure-test', version: '1' });
  const transport = new StdioClientTransport({command: process.execPath, args: [process.env.TEST_ENTRY || 'dist/index.js'], stderr: 'pipe', env: {
    MEMDATA_API_KEY: secret, MEMDATA_API_URL: `http://127.0.0.1:${server.address().port}`,
  }});
  let logs = '';
  transport.stderr.on('data', chunk => { logs += chunk; });
  try {
    await client.connect(transport);
    for (status of [401, 403, 409, 422, 307, 200, 0]) {
      if (!status) { server.close(); server.closeAllConnections(); await once(server, 'close'); }
      const result = await client.callTool({name: 'memdata_vault_read', arguments: {vault: 'studio'}});
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, status === 409 ? /reconcile/ : status >= 400 ? new RegExp(String(status)) : /network/);
      if (status) {
        assert.equal(requests.length, 1);
        const [method, url, authorized, body] = requests.shift();
        assert.deepEqual([method, url, authorized, JSON.parse(body)], ['POST','/api/memdata/vault',true,{op:'read',vault:'studio'}]);
      }
      logs += JSON.stringify(result);
    }
  } finally {
    if (server.listening) server.close();
    await client.close();
  }
  assert.ok(!logs.includes(secret) && !logs.includes(marker));
});
