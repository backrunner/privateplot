import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler';

const build = new URL('../dist/server/', import.meta.url);
const migrations = new URL('../migrations/', import.meta.url);
const { main, assets, rules, compatibility_date } = JSON.parse(await readFile(new URL('wrangler.json', build), 'utf8'));

const TEST_KEY = 'a1b2c3d4e5f67890abcdef1234567890';
const AUTH_HEADERS = {
  'Content-Type': 'application/json',
  'X-Internal-Auth-Token': 'test-token',
};

const received = [];
let mockServer;
let mockEndpoint;
let disabledServer;
let enabledServer;

async function applyMigrations(db) {
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
    await db.batch(statements.map(sql => db.prepare(sql)));
  }
}

async function waitForPayloads(expectedCount, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (received.length < expectedCount) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${expectedCount} IndexNow requests (got ${received.length})`);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

before(async () => {
  mockServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const { port } = mockServer.address();
  mockEndpoint = `http://127.0.0.1:${port}/indexnow`;

  disabledServer = createTestHarness({
    root: fileURLToPath(build),
    workers: [{ config: {
      name: 'privateplot-indexnow-disabled', main, assets, rules, no_bundle: true, compatibility_date,
      compatibility_flags: ['nodejs_compat'],
      d1_databases: [{ binding: 'DB', database_name: 'test-disabled', database_id: '00000000-0000-4000-8000-000000000002' }],
      vars: { INTERNAL_AUTH_TOKEN: 'test-token' },
    } }],
  });
  await disabledServer.listen();
  await applyMigrations((await disabledServer.getWorker().getEnv()).DB);

  enabledServer = createTestHarness({
    root: fileURLToPath(build),
    workers: [{ config: {
      name: 'privateplot-indexnow-enabled', main, assets, rules, no_bundle: true, compatibility_date,
      compatibility_flags: ['nodejs_compat'],
      d1_databases: [{ binding: 'DB', database_name: 'test-enabled', database_id: '00000000-0000-4000-8000-000000000003' }],
      vars: {
        INTERNAL_AUTH_TOKEN: 'test-token',
        SITE_URL: 'https://example.blog',
        INDEXNOW_KEY: TEST_KEY,
        INDEXNOW_ENDPOINT: mockEndpoint,
      },
    } }],
  });
  await enabledServer.listen();
  await applyMigrations((await enabledServer.getWorker().getEnv()).DB);
});

after(async () => {
  await Promise.all([
    disabledServer?.close(),
    enabledServer?.close(),
    new Promise(resolve => mockServer?.close(resolve)),
  ]);
});

test('IndexNow stays disabled by default when INDEXNOW_KEY is unset', async () => {
  const keyRes = await disabledServer.fetch(`/${TEST_KEY}.txt`);
  assert.equal(keyRes.status, 404);

  const manualRes = await disabledServer.fetch('/api/internal/indexnow', {
    method: 'POST',
    headers: AUTH_HEADERS,
  });
  assert.equal(manualRes.status, 503);
  const manualBody = await manualRes.json();
  assert.equal(manualBody.enabled, false);

  const publishRes = await disabledServer.fetch('/api/internal/article', {
    method: 'PUT',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ title: 'No IndexNow', slug: 'no-indexnow', content: 'Hello world' }),
  });
  assert.equal(publishRes.status, 201);
  assert.equal(received.length, 0);
});

test('IndexNow serves verification file and submits URLs on mutations and manual triggers', async () => {
  // Ownership verification file works and does not shadow robots.txt or unknown .txt paths
  const keyRes = await enabledServer.fetch(`/${TEST_KEY}.txt`);
  assert.equal(keyRes.status, 200);
  assert.match(keyRes.headers.get('content-type') ?? '', /^text\/plain/i);
  assert.equal(keyRes.headers.get('x-robots-tag'), 'noindex');
  assert.equal(await keyRes.text(), TEST_KEY);

  const wrongKeyRes = await enabledServer.fetch('/wrong-key-123456.txt');
  assert.equal(wrongKeyRes.status, 404);

  const robotsRes = await enabledServer.fetch('/robots.txt');
  assert.equal(robotsRes.status, 200);
  assert.ok((await robotsRes.text()).includes('Sitemap: https://example.blog/sitemap.xml'));

  // Auth is required for manual IndexNow endpoint
  assert.equal((await enabledServer.fetch('/api/internal/indexnow', { method: 'POST' })).status, 401);

  // Article create triggers IndexNow notification
  const created = await enabledServer.fetch('/api/internal/article', {
    method: 'PUT',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ title: 'IndexNow Post', slug: 'indexnow-post', content: 'Content body' }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  await waitForPayloads(1);
  assert.deepEqual(received[0].body, {
    host: 'example.blog',
    key: TEST_KEY,
    keyLocation: `https://example.blog/${TEST_KEY}.txt`,
    urlList: ['https://example.blog/article/indexnow-post', 'https://example.blog/'],
  });

  // Article update triggers IndexNow notification
  const updated = await enabledServer.fetch(`/api/internal/article?id=${id}`, {
    method: 'PATCH',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ title: 'Updated IndexNow Post' }),
  });
  assert.equal(updated.status, 200);
  await waitForPayloads(2);
  assert.deepEqual(received[1].body.urlList, [
    'https://example.blog/article/indexnow-post',
    'https://example.blog/',
  ]);

  // Friend link create triggers /links notification
  const createdLink = await enabledServer.fetch('/api/internal/friend-links', {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ name: 'Friend', url: 'https://friend.example.com' }),
  });
  assert.equal(createdLink.status, 201);
  const { id: linkId } = await createdLink.json();
  await waitForPayloads(3);
  assert.deepEqual(received[2].body.urlList, ['https://example.blog/links']);

  // Manual full-site submission submits /, /links, and all published articles
  const manualAll = await enabledServer.fetch('/api/internal/indexnow', {
    method: 'POST',
    headers: AUTH_HEADERS,
  });
  assert.equal(manualAll.status, 200);
  const manualAllBody = await manualAll.json();
  assert.equal(manualAllBody.enabled, true);
  assert.equal(manualAllBody.ok, true);
  assert.deepEqual(manualAllBody.submitted, [
    'https://example.blog/',
    'https://example.blog/links',
    'https://example.blog/article/indexnow-post',
  ]);
  await waitForPayloads(4);

  // Manual submission with explicit URLs filters out foreign hosts
  const manualCustom = await enabledServer.fetch('/api/internal/indexnow', {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ urls: ['/article/indexnow-post', 'https://other-host.example/ignore'] }),
  });
  assert.equal(manualCustom.status, 200);
  const manualCustomBody = await manualCustom.json();
  assert.deepEqual(manualCustomBody.submitted, ['https://example.blog/article/indexnow-post']);
  await waitForPayloads(5);

  // Article delete notifies IndexNow about the removed URL and /
  const deleted = await enabledServer.fetch(`/api/internal/article?id=${id}`, {
    method: 'DELETE',
    headers: AUTH_HEADERS,
  });
  assert.equal(deleted.status, 204);
  await waitForPayloads(6);
  assert.deepEqual(received[5].body.urlList, [
    'https://example.blog/article/indexnow-post',
    'https://example.blog/',
  ]);

  // Friend link delete triggers /links notification
  const deletedLink = await enabledServer.fetch(`/api/internal/friend-links/${linkId}`, {
    method: 'DELETE',
    headers: AUTH_HEADERS,
  });
  assert.equal(deletedLink.status, 204);
  await waitForPayloads(7);
  assert.deepEqual(received[6].body.urlList, ['https://example.blog/links']);
});
