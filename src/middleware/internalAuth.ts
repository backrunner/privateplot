import { env } from 'cloudflare:workers';
import type { APIContext, MiddlewareNext } from 'astro';

export async function internalAuth(
  { request, routePattern }: APIContext,
  next: MiddlewareNext
) {
  // Check if the request is for an internal API
  if (!routePattern.startsWith('/api/internal/')) {
    return next();
  }

  const authToken = request.headers.get('X-Internal-Auth-Token');

  const expectedToken =
    "INTERNAL_AUTH_TOKEN" in env && typeof env.INTERNAL_AUTH_TOKEN === "string" ? env.INTERNAL_AUTH_TOKEN : undefined;

  if (!expectedToken) {
    console.error('INTERNAL_AUTH_TOKEN is not configured');
    return new Response(JSON.stringify({
      error: 'Internal server configuration error'
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (!authToken || authToken !== expectedToken) {
    return new Response(JSON.stringify({
      error: 'Unauthorized access to internal API'
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  return next();
}
