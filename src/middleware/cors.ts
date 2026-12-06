import type { APIContext, MiddlewareNext } from 'astro';
import { SITE_URL } from '../consts';
import { isInternalApiRequest } from './internalAuth';

const allowedOrigins = new Set([new URL(SITE_URL).origin]);

export async function cors({ request, routePattern, url }: APIContext, next: MiddlewareNext) {
  if (!routePattern.startsWith('/api/') || isInternalApiRequest(routePattern, url.pathname)) {
    return next();
  }

  const origin = request.headers.get('Origin');
  const allowed = origin !== null && allowedOrigins.has(origin);
  const response = allowed && request.method === 'OPTIONS'
    ? new Response(null, { status: 204 })
    : await next();
  const result = new Response(response.body, response);
  result.headers.append('Vary', 'Origin');
  if (allowed) {
    result.headers.set('Access-Control-Allow-Origin', origin);
    result.headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    result.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  }
  return result;
}
