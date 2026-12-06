import { env } from 'cloudflare:workers';
import type { APIContext, MiddlewareNext } from 'astro';

const INTERNAL_API_PATH = /^\/+api\/internal(?:\/|$)/i;
const encoder = new TextEncoder();

type WorkersSubtleCrypto = SubtleCrypto & {
  timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
};

export function isInternalApiRequest(routePattern: string, pathname: string): boolean {
  return routePattern.startsWith('/api/internal/') || INTERNAL_API_PATH.test(pathname);
}

async function tokensMatch(actual: string, expected: string): Promise<boolean> {
  const [actualDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(actual)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const subtle: WorkersSubtleCrypto = crypto.subtle;
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(actualDigest, expectedDigest);
  }
  const actualBytes = new Uint8Array(actualDigest);
  const expectedBytes = new Uint8Array(expectedDigest);
  let diff = 0;
  for (let i = 0; i < actualBytes.length; i++) {
    diff |= actualBytes[i] ^ expectedBytes[i];
  }
  return diff === 0;
}

function withNoStore(response: Response): Response {
  const result = new Response(response.body, response);
  result.headers.set('Cache-Control', 'no-store');
  return result;
}

export async function internalAuth(
  { request, routePattern, url }: APIContext,
  next: MiddlewareNext
) {
  if (!isInternalApiRequest(routePattern, url.pathname)) {
    return next();
  }

  const authToken = request.headers.get('X-Internal-Auth-Token');

  const expectedToken =
    'INTERNAL_AUTH_TOKEN' in env && typeof env.INTERNAL_AUTH_TOKEN === 'string' && env.INTERNAL_AUTH_TOKEN.length > 0
      ? env.INTERNAL_AUTH_TOKEN
      : undefined;

  if (!expectedToken) {
    console.error('INTERNAL_AUTH_TOKEN is not configured');
    return new Response(JSON.stringify({
      error: 'Internal server configuration error'
    }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      }
    });
  }

  if (!authToken || !(await tokensMatch(authToken, expectedToken))) {
    return new Response(JSON.stringify({
      error: 'Unauthorized access to internal API'
    }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      }
    });
  }

  return withNoStore(await next());
}
