// Worker bindings. Regenerate from wrangler.toml with npm run generate:worker-types.
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
  }
}

interface Env extends Cloudflare.Env {}
