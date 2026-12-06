import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.url));

function run(cwd, host, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd, env: { ...process.env, PRIVATEPLOT_HOST: host, INTERNAL_AUTH_TOKEN: 'test' }, timeout: 5000,
    });
    let output = '';
    let answered = false;
    child.stdout.on('data', data => {
      output += data;
      if (!answered && /Do you want to publish these|Are you sure you want to delete/.test(output)) {
        answered = true;
        child.stdin.end('y\n');
      }
    });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}

test('the CLI preserves notes and routes create, skip, update and delete to the configured instance', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'privateplot-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const note = join(dir, 'note.md');
  const draft = '---\r\ndraft: true\r\n---\r\nUnpublished.\r\n';
  await writeFile(join(dir, 'draft.md'), draft);
  await writeFile(note, '\uFEFF---\r\n# Keep me\r\ntitle: "Cost $&"\r\nkeywords: [test]\r\n---\r\n    code\r\n');
  const methods = [];
  let deleteResponse = 204;
  const server = createServer(async (request, response) => {
    methods.push(request.method);
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.method === 'PUT' && methods.length === 1) {
      assert.match(JSON.parse(body).content, /keywords:/);
      // Simulate an editor save between the remote write and local bookkeeping.
      await writeFile(note, (await readFile(note, 'utf8')).replace('    code', '    edited'));
    }
    if (request.method === 'DELETE') response.writeHead(deleteResponse).end();
    else response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'test-id' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const host = `http://127.0.0.1:${server.address().port}/`;
  const invoke = async (...args) => {
    const result = await run(dir, host, args);
    assert.equal(result.code, 0, result.output);
    return result.output;
  };

  await invoke('publish', '.');
  const saved = await readFile(note, 'utf8');
  assert.match(saved, /^\uFEFF---\r\n# Keep me\r\n/);
  assert.ok(saved.includes('Cost $&'));
  assert.ok(saved.endsWith('    edited\r\n'));
  assert.equal(await readFile(join(dir, 'draft.md'), 'utf8'), draft);
  await invoke('publish', 'note.md');
  assert.match(await invoke('publish', 'note.md'), /1 skipped/);
  await invoke('delete', 'note.md');
  assert.doesNotMatch(await readFile(note, 'utf8'), /privateplot-id/);
  await invoke('publish', 'note.md');
  assert.deepEqual(methods, ['PUT', 'PATCH', 'DELETE', 'PUT']);
  deleteResponse = 404;
  assert.equal((await run(dir, host, ['delete', 'note.md'])).code, 1);
  assert.match(await readFile(note, 'utf8'), /privateplot-id: test-id/);
  const secondHost = await run(dir, host + 'other-instance/', ['publish', 'note.md']);
  assert.equal(secondHost.code, 0, secondHost.output);
  assert.equal(methods.at(-1), 'PUT');
});

test('settings rejects non-local HTTP hosts and securely stores stdin tokens with 0600 permissions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'privateplot-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const runSettings = (args, stdinText) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'settings', ...args], {
      cwd: dir,
      env: { ...process.env, PRIVATEPLOT_HOST: '', INTERNAL_AUTH_TOKEN: '' },
      timeout: 5000,
    });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
    if (stdinText !== undefined) child.stdin.end(stdinText);
    else child.stdin.end();
  });

  for (const badHost of ['http://example.com', 'http://localhost.example.com']) {
    const rejected = await runSettings(['--host', badHost]);
    assert.equal(rejected.code, 1, `expected ${badHost} to be rejected`);
    assert.match(rejected.output, /must use HTTPS/);
  }

  const configPath = join(dir, '.privateplot');
  await writeFile(configPath, 'instanceHost: https://old.example\n', { mode: 0o644 });
  await chmod(configPath, 0o644);

  const saved = await runSettings(['--host', 'example.com', '--token-stdin'], 'secret-from-stdin\n');
  assert.equal(saved.code, 0, saved.output);
  const content = await readFile(configPath, 'utf8');
  assert.match(content, /instanceHost:\s+https:\/\/example\.com/);
  assert.match(content, /internalAuthToken:\s+secret-from-stdin/);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
});
