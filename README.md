<div align="center">
  <h1>PrivatePlot</h1>
  <p>Yet another Astro blog with highly customized styles runs on Cloudflare Workers.</p>
</div>

![](./.github/demo.png)

## 🌏 Live Demo

[backrunner.blog](https://backrunner.blog)

## 🌌 Features

- Astro server-rendered blog with progressive article pagination.
- Article discussions powered by Blua, loaded when readers approach the comments.
- Friend links page at `/links`, managed with `privateplot links add|modify|delete|list` from the CLI.
- Runs on Cloudflare Workers with D1.
- Based on SSR, no page generation.

## 📦 Deploy

> This project is built mainly for my personal usage, it will not accept feature requests about theme customization.

1. Install dependencies with Node.js 22.23.4 or newer and run `npm ci`.
2. Copy `wrangler.toml.tmpl` to `wrangler.toml` and set the `DB` binding to your D1 database. If you already have a Pages deployment, reuse its D1 database ID.
3. Set the canonical URL with `SITE_URL` at build time. Site defaults are in `src/consts.ts`.
4. Run `npm run db:migrate:prod` and `npm run deploy` to apply the D1 migrations and deploy the Worker.
5. Set `INTERNAL_AUTH_TOKEN` with `npx wrangler secret put INTERNAL_AUTH_TOKEN`. For a Pages migration, verify the Worker before moving the site's domain to it.

For local development, set `INTERNAL_AUTH_TOKEN` in `.dev.vars`, run `npm run db:migrate:local`, and start `npm run dev`. Use `npm run build` and `npm run preview` to test the production build with local D1.

## 🧾 License

Apache 2.0 (Private image assets are not included)

## Blua comments

Set both `PUBLIC_BLUA_ENDPOINT` (the Blua public gateway origin) and `PUBLIC_BLUA_SITE_KEY` as Worker variables or build-time environment variables to use Blua on article pages. Register the blog's exact origin in the Blua admin. The existing article slug remains the thread key across navigation and page-title changes. Leave both variables unset to serve articles without a comment section.

## IndexNow (Optional)

IndexNow is disabled by default. To enable it, set `INDEXNOW_KEY` (8–128 alphanumeric or hyphen characters) as a Worker variable or secret (for example, `npx wrangler secret put INDEXNOW_KEY`). Optional variables:

- `INDEXNOW_ENDPOINT` — defaults to `https://api.indexnow.org/indexnow`
- `INDEXNOW_KEY_LOCATION` — defaults to `<SITE_URL>/<INDEXNOW_KEY>.txt`

When enabled:
- The verification file is automatically served at `/<INDEXNOW_KEY>.txt`.
- Creating, updating, or deleting articles and friend links automatically submits affected URLs to IndexNow in the background.
- You can manually submit all public URLs (or a custom `{ "urls": [...] }` list) via `POST /api/internal/indexnow` with `X-Internal-Auth-Token`.

## Dynamic OG Images

1200×630 PNG Open Graph cards matching the site's dark frosted-glass and Tyndall spotlight aesthetic are rendered on demand and cached at the edge:

- `/og/site.png` — Homepage card.
- `/og/links.png` — Friend links card.
- `/og/article/<slug>.png` — Article card (used automatically when an article has no custom frontmatter cover or inline image, or when frontmatter sets `ogImage: auto`).

### Caching & Cache Clearing
- Page metadata emits content-hashed URLs (`?v=<hash>`) so social crawlers and CDNs pick up visual or content updates immediately while caching unchanged images cleanly.
- Cached entries in Cloudflare Workers Cache API are automatically purged when articles or friend links are created, updated, or deleted.
- Manual cache clearing is available via `DELETE /api/internal/og-cache` (or `POST /api/internal/og-cache`) with `X-Internal-Auth-Token`:
  - Empty body or `{ "all": true }` clears site, links, and all article OG caches.
  - `{ "targets": ["site", "links"], "slugs": ["my-post"] }` clears specific entries.
- Optional Worker environment variables:
  - `OG_CACHE_VERSION` — Bump to globally invalidate all versioned OG image URLs and edge caches.
  - `OG_FONT_CSS_ORIGIN` — Override the CJK subset font CSS origin (defaults to `https://fonts.googleapis.com`; set to `off` to use bundled Latin fonts only).
