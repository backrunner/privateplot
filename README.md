<div align="center">
  <h1>PrivatePlot</h1>
  <p>Yet another Astro blog with highly customized styles runs on Cloudflare Workers.</p>
</div>

![](./.github/demo.png)

## 🌏 Live Demo

[backrunner.blog](https://backrunner.blog)

## 🌌 Features

- Astro server-rendered blog with progressive article pagination.
- Customized [Artalk](https://artalk.js.org/) integrated, easy to setup a comment system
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

Set both `PUBLIC_BLUA_ENDPOINT` (the Blua public gateway origin) and `PUBLIC_BLUA_SITE_KEY` as Worker variables or build-time environment variables to use Blua on article pages. Register the blog's exact origin in the Blua admin. The existing article slug remains the thread key across navigation and page-title changes. With both variables unset the blog uses its existing Artalk installation. Switching services selects a different comment store.
