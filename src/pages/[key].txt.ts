import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { IndexNowService } from '../services/IndexNowService';

/**
 * Dynamically serves the IndexNow ownership verification file at `/<INDEXNOW_KEY>.txt`
 * when IndexNow is enabled. Returns 404 when disabled or when the key does not match.
 */
export const GET: APIRoute = ({ params, site }) => {
  const indexNow = new IndexNowService(env, site);
  if (!indexNow.matchesKey(params.key)) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  return new Response(indexNow.getKey(), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
      'X-Robots-Tag': 'noindex',
    },
  });
};
