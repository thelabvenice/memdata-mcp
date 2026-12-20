// Run in an isolated snapshot after npm ci --ignore-scripts. Never publishes.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import formats from 'ajv-formats';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const manifest = json('server.json');
const pkg = json('package.json');
assert.equal(manifest.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
const bytes = execFileSync('curl', ['-fsS','--max-time','30',manifest.$schema]);
assert.equal(createHash('sha256').update(bytes).digest('hex'), '3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0');
const ajv = new Ajv({strict:false});
formats(ajv);
assert.ok(ajv.validate(JSON.parse(bytes.toString()),manifest), ajv.errorsText());
execFileSync('npm',['test'],{stdio:'inherit'});
const dir = mkdtempSync(join(tmpdir(),'memdata-install-'));
const [tar] = JSON.parse(execFileSync('npm',['pack','--json','--offline','--ignore-scripts','--pack-destination',dir]));
assert.equal(tar.name,'memdata-mcp');
assert.equal(tar.version,manifest.version);
const expected = ['LICENSE','README.md','package.json','vault/SKILL.md','vault/unpack.mjs',
  ...['index','vault'].flatMap(base => ['js','js.map','d.ts','d.ts.map'].map(ext => `dist/${base}.${ext}`))];
assert.deepEqual(tar.files.map(f => f.path).sort(),expected.sort());
execFileSync('npm',['install','--ignore-scripts','--no-fund','--no-audit',`./${tar.filename}`],{cwd:dir,stdio:'inherit'});
const installed = join(dir,'node_modules',pkg.name);
for (const name of expected) assert.ok(readFileSync(name).equals(readFileSync(join(installed,name))), `Package drift: ${name}`);
const bin = join(dir,'node_modules','.bin','memdata-mcp');
const client = new Client({ name:'clean-install', version:'1' });
try {
  await client.connect(new StdioClientTransport({command:bin, cwd:dir, env:{ MEMDATA_API_KEY:randomUUID() }}));
  assert.equal(client.getServerVersion().version,pkg.version);
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(),['commit','export','lint','read'].map(op => `memdata_vault_${op}`));
} finally { await client.close(); }
execFileSync(process.execPath,['--test','vault/http.test.mjs'],{stdio:'inherit',env:{...process.env,TEST_ENTRY:join(installed,'dist/index.js')}});
console.log('Verified clean install', tar.id, tar.integrity, join(dir,tar.filename));
