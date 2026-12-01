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
    name: 'privateplot-og-test',
    main,
    assets,
    rules,
    no_bundle: true,
    compatibility_date,
    compatibility_flags: ['nodejs_compat'],
    d1_databases: [{ binding: 'DB', database_name: 'test', database_id: '00000000-0000-4000-8000-000000000003' }],
    vars: {
      INTERNAL_AUTH_TOKEN: 'test-token',
      // Keep unit tests deterministic and offline-safe
      OG_FONT_CSS_ORIGIN: 'off',
    },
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

function parsePngDimensions(bytes) {
  // Verify PNG signature (8 bytes) + IHDR chunk (width @ 16..20, height @ 20..24)
  assert.ok(bytes.byteLength > 24, 'PNG buffer should be longer than 24 bytes');
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i++) {
    assert.equal(bytes[i], signature[i], `Invalid PNG signature byte at index ${i}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function internalRequest(path, method, body) {
  return server.fetch(path, {
    method,
    headers: {
      'X-Internal-Auth-Token': 'test-token',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test('generates 1200x630 PNG OG images for site, links, and articles with caching and 304 revalidation', async () => {
  const created = await internalRequest('/api/internal/article', 'PUT', {
    title: 'Building Dynamic OG Images on Cloudflare Workers',
    slug: 'dynamic-og-workers',
    content: [
      '---',
      'category: Engineering',
      'tags: [Astro, Cloudflare, OG]',
      'description: Fast edge-rendered Open Graph cards with Tyndall spotlight aesthetics.',
      '---',
      'Article body without inline images.',
    ].join('\n'),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();

  // Article page links to versioned generated OG image with matching dimensions
  const articleHtml = await (await server.fetch('/article/dynamic-og-workers')).text();
  const ogMatch = /<meta property="og:image" content="([^"]+)"/.exec(articleHtml);
  assert.ok(ogMatch, 'Article page should emit og:image');
  const ogUrl = new URL(ogMatch[1]);
  assert.equal(ogUrl.pathname, '/og/article/dynamic-og-workers.png');
  const versionHash = ogUrl.searchParams.get('v');
  assert.match(versionHash ?? '', /^[0-9a-f]{16}$/);
  assert.ok(articleHtml.includes('<meta property="og:image:width" content="1200"'));
  assert.ok(articleHtml.includes('<meta property="og:image:height" content="630"'));
  assert.ok(articleHtml.includes('<meta property="og:image:type" content="image/png"'));
  assert.ok(articleHtml.includes('<meta name="twitter:card" content="summary_large_image"'));

  // 1st request -> MISS, valid 1200x630 PNG, immutable cache for matching ?v=
  const firstRes = await server.fetch(`${ogUrl.pathname}${ogUrl.search}`);
  if (firstRes.status !== 200) {
    assert.fail(`Expected 200 for ${ogUrl.pathname}, got ${firstRes.status}: ${await firstRes.text()}`);
  }
  assert.equal(firstRes.headers.get('content-type'), 'image/png');
  assert.equal(firstRes.headers.get('x-og-cache'), 'MISS');
  assert.equal(firstRes.headers.get('x-og-hash'), versionHash);
  assert.match(firstRes.headers.get('cache-control') ?? '', /immutable/);
  const etag = firstRes.headers.get('etag');
  assert.equal(etag, `"og-${versionHash}"`);
  const firstBytes = new Uint8Array(await firstRes.arrayBuffer());
  assert.deepEqual(parsePngDimensions(firstBytes), { width: 1200, height: 630 });

  // 2nd request -> HIT with identical bytes
  const secondRes = await server.fetch(`${ogUrl.pathname}${ogUrl.search}`);
  assert.equal(secondRes.status, 200);
  assert.equal(secondRes.headers.get('x-og-cache'), 'HIT');
  const secondBytes = new Uint8Array(await secondRes.arrayBuffer());
  assert.deepEqual(secondBytes, firstBytes);

  // HEAD request -> 200 empty body with Content-Length
  const headRes = await server.fetch(ogUrl.pathname, { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'image/png');
  assert.equal(Number(headRes.headers.get('content-length')), firstBytes.byteLength);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // Conditional If-None-Match -> 304 Not Modified
  const notModifiedRes = await server.fetch(ogUrl.pathname, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(notModifiedRes.status, 304);
  assert.equal(notModifiedRes.headers.get('x-og-cache'), 'REVALIDATED');

  // Stale ?v= does not get immutable caching
  const staleRes = await server.fetch(`${ogUrl.pathname}?v=0000000000000000`);
  assert.equal(staleRes.status, 200);
  assert.doesNotMatch(staleRes.headers.get('cache-control') ?? '', /immutable/);

  // Site and Links OG images render 1200x630 PNGs and cache cleanly
  for (const path of ['/og/site.png', '/og/links.png']) {
    const missRes = await server.fetch(path);
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get('x-og-cache'), 'MISS');
    assert.deepEqual(parsePngDimensions(new Uint8Array(await missRes.arrayBuffer())), { width: 1200, height: 630 });

    const hitRes = await server.fetch(path);
    assert.equal(hitRes.status, 200);
    assert.equal(hitRes.headers.get('x-og-cache'), 'HIT');
  }

  // Non-existent article and invalid suffix return 404
  assert.equal((await server.fetch('/og/article/does-not-exist.png')).status, 404);
  assert.equal((await server.fetch('/og/article/dynamic-og-workers')).status, 404);

  // Frontmatter `ogImage: auto` forces generated OG card even when inline <img> exists
  const autoRes = await internalRequest('/api/internal/article', 'PUT', {
    title: 'Auto OG Card Override',
    slug: 'auto-og-override',
    content: '---\nogImage: auto\n---\n![Inline](https://example.com/inline.png)\n\nBody text.',
  });
  assert.equal(autoRes.status, 201);
  const { id: autoId } = await autoRes.json();
  const autoHtml = await (await server.fetch('/article/auto-og-override')).text();
  assert.ok(autoHtml.includes('/og/article/auto-og-override.png?v='));

  assert.equal((await internalRequest(`/api/internal/article?id=${id}`, 'DELETE')).status, 204);
  assert.equal((await internalRequest(`/api/internal/article?id=${autoId}`, 'DELETE')).status, 204);
});

test('automatically purges OG cache on content mutations and supports manual cache clearing', async () => {
  // Unauthenticated purge is rejected
  assert.equal((await server.fetch('/api/internal/og-cache', { method: 'DELETE' })).status, 401);

  // Create article and warm caches
  const created = await internalRequest('/api/internal/article', 'PUT', {
    title: 'Initial OG Title',
    slug: 'cache-purge-demo',
    content: 'Initial body summary for OG cache test.',
  });
  assert.equal(created.status, 201);
  const { id: articleId } = await created.json();

  const warmArticle = await server.fetch('/og/article/cache-purge-demo.png');
  assert.equal(warmArticle.status, 200);
  const initialHash = warmArticle.headers.get('x-og-hash');
  assert.equal((await server.fetch('/og/article/cache-purge-demo.png')).headers.get('x-og-cache'), 'HIT');

  // Updating the article invalidates its OG cache and changes the hash
  const updated = await internalRequest(`/api/internal/article?id=${articleId}`, 'PATCH', {
    title: 'Updated OG Title',
  });
  assert.equal(updated.status, 200);
  const afterUpdate = await server.fetch('/og/article/cache-purge-demo.png');
  assert.equal(afterUpdate.status, 200);
  assert.equal(afterUpdate.headers.get('x-og-cache'), 'MISS');
  assert.notEqual(afterUpdate.headers.get('x-og-hash'), initialHash);

  // Warm site and links caches
  await server.fetch('/og/site.png');
  await server.fetch('/og/links.png');
  assert.equal((await server.fetch('/og/site.png')).headers.get('x-og-cache'), 'HIT');
  assert.equal((await server.fetch('/og/links.png')).headers.get('x-og-cache'), 'HIT');

  // Friend link mutation automatically purges links OG cache
  const createLink = await internalRequest('/api/internal/friend-links', 'POST', {
    name: 'Test Friend',
    url: 'https://friend.example.com',
    description: 'A friend blog',
  });
  assert.equal(createLink.status, 201);
  const { id: linkId } = await createLink.json();
  assert.equal((await server.fetch('/og/links.png')).headers.get('x-og-cache'), 'MISS');
  assert.equal((await server.fetch('/og/links.png')).headers.get('x-og-cache'), 'HIT');

  // Manual selective purge clears only site while keeping links warm
  const selectivePurge = await internalRequest('/api/internal/og-cache', 'DELETE', {
    targets: ['site'],
  });
  assert.equal(selectivePurge.status, 200);
  const selectiveBody = await selectivePurge.json();
  assert.equal(selectiveBody.ok, true);
  assert.equal(selectiveBody.scope, 'selected');
  assert.equal(selectiveBody.purged, 1);
  assert.equal((await server.fetch('/og/site.png')).headers.get('x-og-cache'), 'MISS');
  assert.equal((await server.fetch('/og/links.png')).headers.get('x-og-cache'), 'HIT');

  // Manual full purge clears site, links, and all articles
  await server.fetch('/og/site.png');
  await server.fetch('/og/article/cache-purge-demo.png');
  const fullPurge = await internalRequest('/api/internal/og-cache', 'DELETE');
  assert.equal(fullPurge.status, 200);
  const fullBody = await fullPurge.json();
  assert.equal(fullBody.ok, true);
  assert.equal(fullBody.scope, 'all');
  assert.ok(fullBody.purged >= 3);

  assert.equal((await server.fetch('/og/site.png')).headers.get('x-og-cache'), 'MISS');
  assert.equal((await server.fetch('/og/links.png')).headers.get('x-og-cache'), 'MISS');
  assert.equal((await server.fetch('/og/article/cache-purge-demo.png')).headers.get('x-og-cache'), 'MISS');

  // Deleting article invalidates site cache and makes article OG return 404
  await server.fetch('/og/site.png');
  assert.equal((await server.fetch('/og/site.png')).headers.get('x-og-cache'), 'HIT');
  assert.equal((await internalRequest(`/api/internal/article?id=${articleId}`, 'DELETE')).status, 204);
  assert.equal((await server.fetch('/og/article/cache-purge-demo.png')).status, 404);
  assert.equal((await server.fetch('/og/site.png')).headers.get('x-og-cache'), 'MISS');

  // Cleanup friend link
  assert.equal((await internalRequest(`/api/internal/friend-links/${linkId}`, 'DELETE')).status, 204);
});
