import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler';

const build = new URL('../dist/server/', import.meta.url);
const migrations = new URL('../migrations/', import.meta.url);
const { main, assets, rules, compatibility_date } = JSON.parse(await readFile(new URL('wrangler.json', build), 'utf8'));
const server = createTestHarness({
  root: fileURLToPath(build),
  workers: [{ config: {
    name: 'privateplot-test', main, assets, rules, no_bundle: true, compatibility_date,
    compatibility_flags: ['nodejs_compat'],
    d1_databases: [{ binding: 'DB', database_name: 'test', database_id: '00000000-0000-4000-8000-000000000001' }],
    vars: { INTERNAL_AUTH_TOKEN: 'test-token' },
  } }],
});
let db;

before(async () => {
  await server.listen();
  ({ DB: db } = await server.getWorker().getEnv());
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
    await db.batch(statements.map(sql => db.prepare(sql)));
  }
});
after(() => server.close());

function writeArticle(method, body, id) {
  return server.fetch('/api/internal/article' + (id ? '?id=' + id : ''), {
    method, headers: { 'Content-Type': 'application/json', 'X-Internal-Auth-Token': 'test-token' },
    body: body && JSON.stringify(body),
  });
}

test('repeated reads preserve article text and feeds follow updates and deletion', async () => {
  const stamp = '2026-10-01T00:00:00.000Z';
  const created = await writeArticle('PUT', { title: stamp, slug: '日記', content: stamp });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const path = '/article/' + encodeURIComponent('日記');
  for (let i = 0; i < 2; i++) {
    const response = await server.fetch(path);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes('<p>' + stamp + '</p>'));
    assert.ok((await (await server.fetch('/rss.xml')).text()).includes(stamp));
  }
  const sitemap = await (await server.fetch('/sitemap.xml')).text();
  const home = await (await server.fetch('/')).text();
  const canonical = new URL(/<link rel="canonical" href="([^"]+)"/.exec(home)[1]);
  assert.ok(sitemap.includes(new URL(path + '/', canonical).href));
  assert.ok(home.includes('rel="manifest"'));

  const update = await writeArticle('PATCH', { title: 'Revised title' }, id);
  assert.equal(update.status, 200);
  assert.ok((await (await server.fetch('/rss.xml')).text()).includes('Revised title'));
  assert.equal((await writeArticle('DELETE', undefined, id)).status, 204);
  assert.equal((await server.fetch(path, { redirect: 'manual' })).status, 404);
  assert.ok(!(await (await server.fetch('/sitemap.xml')).text()).includes(path));
  assert.ok(!(await (await server.fetch('/rss.xml')).text()).includes('Revised title'));
});

test('Markdown publishing tolerates unknown fences, colliding headings and malformed images', async () => {
  const content = '---\r\nkeywords: [notes]\r\nprivateplot-id: local\r\n---\r\n'
    + '    indented code\n\n# Hello\n# Hello\n# Hello 1\n\n~~~unlisted-language\ncode here\n~~~\n\n![cover](http://)';
  const created = await writeArticle('PUT', { title: 'Markdown', content });
  assert.equal(created.status, 201);
  const article = await created.json();
  assert.deepEqual(article.meta, { keywords: ['notes'] });
  assert.ok(article.content.startsWith('    indented code'));
  const ids = Array.from(article.rendered.matchAll(/<h1 id="([^"]+)"/g), match => match[1]);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(article.rendered.includes('code here'));
  assert.equal((await server.fetch('/article/markdown')).status, 200);
  assert.equal((await writeArticle('PUT', { title: 'Markdown', content })).status, 409);
});

test('articles stored without rendered HTML still display their Markdown', async () => {
  await db.prepare(`INSERT INTO articles (id, title, slug, summary, content, meta, created_date, updated_date)
    VALUES ('legacy', 'Legacy', 'legacy', '', '**Visible**', 'old text', 1000000000000, 1000000000000)`).run();
  const response = await server.fetch('/article/legacy');
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes('<strong>Visible</strong>'));
});

test('the write API rejects malformed input and omits fenced examples from generated summaries', async () => {
  assert.equal((await server.fetch('/api/internal/articles')).status, 401);
  const malformed = await server.fetch('/api/internal/article', {
    method: 'PUT', headers: { 'X-Internal-Auth-Token': 'test-token', 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await writeArticle('PUT', { title: 'Invalid', content: '---\nkeywords: [\n---\nbody' })).status, 400);
  const content = '~~~sample\nexample\n~~~~\n\n- A useful article summary.';
  const response = await writeArticle('PUT', { title: 'Summary', content });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).summary, 'A useful article summary.');
});

test('next page stays anchored when a post is inserted and the last visible post is deleted', async () => {
  const timestamp = Date.now() + 86_400_000;
  const insert = db.prepare(`INSERT INTO articles (id, title, slug, summary, content, created_date, updated_date)
    VALUES (?, ?, ?, '', 'body', ?, ?)`);
  await db.batch(Array.from({ length: 12 }, (_, i) => {
    const key = 'tie-' + String(i).padStart(2, '0');
    return insert.bind(key, key, key, timestamp, timestamp);
  }));
  const home = await (await server.fetch('/')).text();
  const next = /href="([^"]+)"[^>]*data-next/.exec(home)[1].replaceAll('&amp;', '&');
  await db.batch([insert.bind('tie-99', 'newer', 'newer', timestamp, timestamp), db.prepare("DELETE FROM articles WHERE id IN ('tie-02','tie-11')")]);
  const page = await (await server.fetch(next)).text();
  assert.ok(page.includes('href="/article/tie-01"'));
  assert.ok(page.includes('href="/article/tie-00"'));
  assert.ok(!page.includes('href="/article/tie-03"'));
});
