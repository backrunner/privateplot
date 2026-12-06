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
  assert.ok(sitemap.includes(`<loc>${new URL(path, canonical).href}</loc>`));
  assert.ok(!sitemap.includes(`<loc>${new URL(path + '/', canonical).href}</loc>`));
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

test('SEO metadata, structured data, feeds, robots.txt, and canonical redirects are consistent', async () => {
  const robotsResponse = await server.fetch('/robots.txt');
  assert.equal(robotsResponse.status, 200);
  assert.match(robotsResponse.headers.get('content-type') ?? '', /^text\/plain/i);
  const robots = await robotsResponse.text();
  assert.ok(robots.includes('User-agent: GPTBot'));
  assert.ok(robots.includes('Disallow: /api/'));
  assert.match(robots, /^Sitemap: https?:\/\/.+\/sitemap\.xml$/m);

  const apiResponse = await server.fetch('/api/articles');
  assert.equal(apiResponse.status, 200);
  assert.equal(apiResponse.headers.get('x-robots-tag'), 'noindex, nofollow');

  const content = [
    '---',
    'description: "Custom SEO summary for testing </script> safety"',
    'keywords: [Astro, SEO]',
    'tags: [seo, Cloudflare]',
    'category: Engineering',
    '---',
    '![Hero image](https://example.com/hero.png)',
    '',
    '这是中文测试正文，用来验证语言检测、图片懒加载和结构化数据输出。',
    '',
    '![Second image](https://example.com/second.png)',
  ].join('\n');
  const created = await writeArticle('PUT', {
    title: 'SEO 全面优化 </script> 指南',
    slug: 'seo-guide',
    content,
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();

  // Trailing-slash URLs 301 redirect to canonical non-trailing-slash paths
  const trailingArticle = await server.fetch('/article/seo-guide/', { redirect: 'manual' });
  assert.equal(trailingArticle.status, 301);
  assert.equal(trailingArticle.headers.get('location'), '/article/seo-guide');

  const trailingLinks = await server.fetch('/links/', { redirect: 'manual' });
  assert.equal(trailingLinks.status, 301);
  assert.equal(trailingLinks.headers.get('location'), '/links');

  // Article page SEO assertions
  const articleRes = await server.fetch('/article/seo-guide');
  assert.equal(articleRes.status, 200);
  const articleHtml = await articleRes.text();
  assert.match(articleHtml, /^<!DOCTYPE html>/i);
  assert.match(articleHtml, /<html\b[^>]*\blang="zh-CN"/);
  assert.ok(articleHtml.includes('<meta name="description" content="Custom SEO summary for testing &lt;/script&gt; safety">') ||
    articleHtml.includes('Custom SEO summary for testing'));
  assert.ok(articleHtml.includes('<meta property="og:site_name"'));
  assert.ok(articleHtml.includes('<meta property="og:locale" content="zh_CN"'));
  assert.ok(articleHtml.includes('<meta property="og:image" content="https://example.com/hero.png"'));
  assert.ok(articleHtml.includes('<meta name="twitter:card" content="summary_large_image"'));
  assert.ok(articleHtml.includes('<meta property="article:section" content="Engineering"'));
  // Individual article:tag entries, deduplicated case-insensitively
  const tagMatches = [...articleHtml.matchAll(/<meta property="article:tag" content="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tagMatches, ['Astro', 'SEO', 'Cloudflare']);
  // First image eager, second image lazy
  assert.match(articleHtml, /<img[^>]*src="https:\/\/example\.com\/hero\.png"[^>]*decoding="async"[^>]*>/);
  assert.doesNotMatch(articleHtml, /<img[^>]*src="https:\/\/example\.com\/hero\.png"[^>]*loading="lazy"/);
  assert.match(articleHtml, /<img[^>]*src="https:\/\/example\.com\/second\.png"[^>]*loading="lazy"/);
  // Semantic <time>
  assert.match(articleHtml, /<time datetime="\d{4}-\d{2}-\d{2}T/);
  // JSON-LD BlogPosting + BreadcrumbList with safe script escaping
  const articleLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(articleHtml);
  assert.ok(articleLdMatch, 'Article page should embed JSON-LD');
  assert.ok(!articleLdMatch[1].includes('</script>'));
  const articleLd = JSON.parse(articleLdMatch[1]);
  const types = articleLd['@graph'].map(node => node['@type']);
  assert.ok(types.includes('BlogPosting'));
  assert.ok(types.includes('BreadcrumbList'));

  // Homepage SEO assertions
  const homeHtml = await (await server.fetch('/')).text();
  assert.match(homeHtml, /^<!DOCTYPE html>/i);
  assert.match(homeHtml, /<h1\b[^>]*class="visually-hidden"/);
  assert.ok(homeHtml.includes('rel="alternate" type="application/rss+xml"'));
  assert.ok(homeHtml.includes('rel="sitemap"'));
  assert.ok(homeHtml.includes('<meta name="twitter:card" content="summary_large_image"'));
  assert.ok(!homeHtml.includes('property="twitter:'));
  assert.ok(homeHtml.includes('<meta property="og:image"'));
  assert.ok(homeHtml.includes('/og/site.png?v='));
  assert.ok(homeHtml.includes('<meta property="og:image:width" content="1200"'));
  assert.ok(homeHtml.includes('<meta property="og:image:height" content="630"'));
  assert.ok(homeHtml.includes('rel="next"'));
  assert.match(homeHtml, /<time datetime="\d{4}-\d{2}-\d{2}T/);
  assert.match(homeHtml, /Read Full<span\b[^>]*class="visually-hidden">:/);
  const homeLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(homeHtml);
  assert.ok(homeLdMatch, 'Homepage should embed JSON-LD');
  const homeLd = JSON.parse(homeLdMatch[1]);
  assert.ok(homeLd['@graph'].some(node => node['@type'] === 'WebSite'));
  assert.ok(homeLd['@graph'].some(node => node['@type'] === 'Blog'));

  // Empty paginated page returns 404 with noindex and no canonical
  const emptyPageRes = await server.fetch('/?page=999');
  assert.equal(emptyPageRes.status, 404);
  const emptyPageHtml = await emptyPageRes.text();
  assert.ok(emptyPageHtml.includes('<meta name="robots" content="noindex, follow"'));
  assert.ok(!emptyPageHtml.includes('rel="canonical"'));

  // Links page SEO assertions
  const linksHtml = await (await server.fetch('/links')).text();
  assert.match(linksHtml, /<html\b[^>]*\blang="zh-CN"/);
  assert.ok(linksHtml.includes('<meta name="twitter:card" content="summary_large_image"'));
  assert.ok(linksHtml.includes('<meta property="og:image"'));
  assert.ok(linksHtml.includes('/og/links.png?v='));
  const linksLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(linksHtml);
  assert.ok(linksLdMatch, 'Links page should embed JSON-LD');
  const linksLd = JSON.parse(linksLdMatch[1]);
  assert.ok(linksLd['@graph'].some(node => node['@type'] === 'CollectionPage'));
  assert.ok(linksLd['@graph'].some(node => node['@type'] === 'BreadcrumbList'));

  // 404 page SEO assertions
  const notFoundRes = await server.fetch('/article/does-not-exist');
  assert.equal(notFoundRes.status, 404);
  const notFoundHtml = await notFoundRes.text();
  assert.match(notFoundHtml, /<h1\b[^>]*>404 - Page not found<\/h1>/);
  assert.ok(notFoundHtml.includes('<meta name="robots" content="noindex, follow"'));
  assert.ok(!notFoundHtml.includes('rel="canonical"'));

  // Sitemap & RSS canonical consistency and headers
  const sitemapRes = await server.fetch('/sitemap.xml');
  assert.equal(sitemapRes.status, 200);
  assert.match(sitemapRes.headers.get('content-type') ?? '', /^application\/xml/i);
  const sitemapXml = await sitemapRes.text();
  assert.ok(sitemapXml.includes('/article/seo-guide</loc>'));
  assert.ok(!sitemapXml.includes('/article/seo-guide/</loc>'));

  const rssRes = await server.fetch('/rss.xml');
  assert.equal(rssRes.status, 200);
  assert.match(rssRes.headers.get('content-type') ?? '', /^application\/rss\+xml/i);
  const rssXml = await rssRes.text();
  assert.ok(rssXml.includes('atom:link'));
  assert.ok(rssXml.includes('/article/seo-guide</link>'));
  assert.ok(!rssXml.includes('/article/seo-guide/</link>'));

  assert.equal((await writeArticle('DELETE', undefined, id)).status, 204);
});

test('internal API auth enforces constant-time token check, no-store caching, and strict CORS isolation', async () => {
  for (const token of [undefined, 'short', 'test-tokeX']) {
    const headers = { Origin: 'https://backrunner.blog' };
    if (token !== undefined) headers['X-Internal-Auth-Token'] = token;
    const res = await server.fetch('/api/internal/articles', { headers });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }

  for (const origin of ['https://backrunner.blog', 'http://backrunner.blog', 'app://obsidian.md']) {
    const preflight = await server.fetch('/api/internal/article', {
      method: 'OPTIONS',
      headers: { Origin: origin },
    });
    assert.equal(preflight.status, 401);
    assert.equal(preflight.headers.get('cache-control'), 'no-store');
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  }

  const authorized = await server.fetch('/api/internal/articles', {
    headers: {
      'X-Internal-Auth-Token': 'test-token',
      Origin: 'https://backrunner.blog',
    },
  });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers.get('cache-control'), 'no-store');
  assert.equal(authorized.headers.get('access-control-allow-origin'), null);

  for (const probePath of ['/API/internal/articles', '/api/internal/nonexistent', '/api/internal/articles/']) {
    const res = await server.fetch(probePath);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }

  const publicAllowed = await server.fetch('/api/articles', {
    headers: { Origin: 'https://backrunner.blog' },
  });
  assert.equal(publicAllowed.status, 200);
  assert.equal(publicAllowed.headers.get('access-control-allow-origin'), 'https://backrunner.blog');
  assert.equal(publicAllowed.headers.get('access-control-allow-credentials'), null);
  assert.equal(publicAllowed.headers.get('access-control-allow-methods'), 'GET, HEAD, OPTIONS');
  assert.equal(publicAllowed.headers.get('access-control-allow-headers'), 'Content-Type');

  for (const disallowedOrigin of ['http://backrunner.blog', 'app://obsidian.md']) {
    const res = await server.fetch('/api/articles', {
      headers: { Origin: disallowedOrigin },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
});
