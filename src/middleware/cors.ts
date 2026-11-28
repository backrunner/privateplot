import type { APIContext, MiddlewareNext } from 'astro';

const allowedOrigins = new Set([
  'app://obsidian.md',
  'https://backrunner.blog',
  'http://backrunner.blog',
]);

export async function cors({ request, routePattern }: APIContext, next: MiddlewareNext) {
  if (!routePattern.startsWith('/api/')) return next();

  const origin = request.headers.get('Origin');
  const allowed = origin !== null && allowedOrigins.has(origin);
  const response = allowed && request.method === 'OPTIONS'
    ? new Response(null, { status: 204 })
    : await next();
  const result = new Response(response.body, response);
  result.headers.append('Vary', 'Origin');
  if (allowed) {
    result.headers.set('Access-Control-Allow-Origin', origin);
    result.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
    result.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Internal-Auth-Token');
    result.headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return result;
}
