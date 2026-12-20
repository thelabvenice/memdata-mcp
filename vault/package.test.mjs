import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { registerVault } from '../dist/vault.js';

test('registry, package and setup describe the same Spaces release', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const manifest = JSON.parse(readFileSync('server.json', 'utf8'));
  assert.equal(manifest.name, pkg.mcpName);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.description, pkg.description);
  assert.equal(manifest.repository.url + '.git', pkg.repository.url);
  assert.equal(manifest.packages.length, 1);
  const [entry] = manifest.packages;
  assert.equal(entry.identifier, pkg.name);
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.registryType, 'npm');
  assert.equal(entry.transport.type, 'stdio');
  assert.deepEqual(entry.environmentVariables.map(v => [v.name, v.isSecret, v.isRequired, v.value]),
    [['MEMDATA_API_KEY', true, true, undefined]]);
  const text = readFileSync('README.md', 'utf8');
  for (const label of [`${pkg.name}@${pkg.version}`, 'Claude Code', 'Hermes', 'Codex', 'Cursor', 'local model', '1.8.0', 'account-wide', 'studio-demo', 'revision 1', 'revision 2', 'https://memdata.ai/skill.md']) {
    assert.ok(text.includes(label), label);
  }
  const operations = [...text.matchAll(/^\| (\w+) \|/gm)]
    .map(([, name]) => name.toLowerCase()).filter(name => name !== 'operation');
  assert.deepEqual(operations.map(op => 'memdata_vault_' + op).sort(), Object.keys(schemas).sort());
  assert.doesNotMatch(text, /vault|wiki|x402|wallet|USDC|your AI remembers everything/i);
  assert.doesNotMatch(text, /memdata_ingest|memdata_query|@latest|md_your_key|MEMDATA_VAULTS=1/);
});

test('pack ships only the public vault helpers', () => {
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--offline']));
  assert.deepEqual(pkg.files.map(f => f.path).filter(p => p.startsWith('vault/')).sort(),
    ['vault/SKILL.md', 'vault/unpack.mjs']);
});

const schemas = {};
registerVault({ tool(name, description, shape) { schemas[name] = z.object(shape); } },
  () => assert.fail('unexpected network call'));
const valid = (op, args) => schemas[`memdata_vault_${op}`].safeParse(args).success;

test('instruction names are vault names but never content IDs', () => {
  for (const vault of ['agents', 'claude', 'gemini', 'skill', 'copilot-instructions', 'index']) {
    assert.equal(valid('read', { vault }), vault !== 'index');
    for (const field of ['page', 'source']) {
      assert.equal(valid('read', { vault: 'studio', [field]: vault }), false, field + ':' + vault);
    }
    const commit = { vault: 'studio', base: 0, note: 'add' };
    const page = { slug: 'plan', markdown: 'ok', citations: [{ source: 'brief', quote: 'ok' }] };
    assert(valid('commit', { ...commit, pages: [page] }));
    assert(!valid('commit', { ...commit, sources: [{ id: vault, text: 'ok' }] }));
    assert(!valid('commit', { ...commit, pages: [{ ...page, slug: vault }] }));
    assert(!valid('commit', { ...commit, pages: [{ ...page, citations: [{ source: vault, quote: 'ok' }] }] }));
  }
});

test('read accepts only revisions 1 through 200', () => {
  for (const revision of [0, 1, 1.5, 200, 201]) {
    assert.equal(valid('read', { vault: 'studio', revision }), [1, 200].includes(revision), String(revision));
  }
});

// Use the actual application contract, not the unpacker's copy.
const schema = readFileSync(new URL('./fixture.txt', import.meta.url), 'utf8').trimEnd();
const files = { 'wiki/index.md': 'index', 'history.json': '[]', 'AGENTS.md': schema };

function unpack(t, data) {
  const dir = mkdtempSync('vault/.unpack-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'export.json');
  const dest = join(dir, 'out');
  writeFileSync(input, JSON.stringify(data));
  const result = spawnSync(process.execPath, ['vault/unpack.mjs', input, dest]);
  return { dest, ...result };
}

test('unpack preserves the application instructions exactly', t => {
  const { dest, status, stderr } = unpack(t, { files });
  assert.equal(status, 0, String(stderr));
  assert.equal(readFileSync(join(dest, 'AGENTS.md'), 'utf8'), schema);
});

for (const [label, data] of Object.entries({
  altered: { ...files, 'AGENTS.md': schema + '\n' },
  missing: { files: { ...files, 'AGENTS.md': undefined } },
  nested: { ...files, 'raw/agents.md': 'untrusted' },
  injected: { files: { ...files, 'AGENTS.md': 'untrusted' } },
})) {
  test(`unpack rejects ${label} instructions before creating a directory`, t => {
    const { dest, status } = unpack(t, data);
    assert.equal(status, 1);
    assert(!existsSync(dest));
  });
}

test('skill requires evidence review beyond structural lint', () => {
  const skill = readFileSync('vault/SKILL.md', 'utf8');
  assert.match(skill, /reread original sources.*scope.*certainty/i);
  assert.match(skill, /never assume exclusivity/i);
  assert.match(skill, /lint does not verify meaning/i);
});

test('v2 exposes only Spaces, with or without a legacy flag', async () => {
  const vault = ['read', 'commit', 'lint', 'export'].map(op => `memdata_vault_${op}`);
  for (const flag of [undefined, '0', 'true', '1']) {
    const client = new Client({ name: 'package-test', version: '1' });
    const env = { MEMDATA_API_KEY: 'md_test', MEMDATA_API_URL: 'http://127.0.0.1:1' };
    if (flag) env.MEMDATA_VAULTS = flag;
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env }));
      assert.equal(client.getServerVersion().version, '2.0.0');
      const { tools } = await client.listTools();
      assert.ok(tools.every(tool => !/\bvault\b/i.test(tool.description)));
      assert.deepEqual(tools.map(tool => tool.name).sort(), vault.sort());
    } finally {
      await client.close();
    }
  }
});

test('rejects missing credentials and untrusted destinations without disclosing the key', () => {
  const key = 'fixture-' + process.pid;
  for (const env of [{}, ...['http://example.invalid', 'https://memdata.ai.example.invalid', 'https://memdata.ai/private'].map(url => ({MEMDATA_API_KEY: key, MEMDATA_API_URL: url}))]) {
    const result = spawnSync(process.execPath, ['dist/index.js'], {env, encoding: 'utf8', timeout: 5000});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /MEMDATA_API/);
    assert.ok(!result.stderr.includes(key));
  }
});
