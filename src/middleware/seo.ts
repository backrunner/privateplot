import type { APIContext, MiddlewareNext } from 'astro';

const TRAILING_SLASH_PAGE = /^\/(?:links|article\/.+)\/+$/;

/**
 * Enforce canonical URLs for page routes (301 stripping trailing slashes)
 * and prevent indexing of API endpoints via X-Robots-Tag.
 */
export async function seoHeaders({ request, url, routePattern }: APIContext, next: MiddlewareNext) {
  if ((request.method === 'GET' || request.method === 'HEAD') && TRAILING_SLASH_PAGE.test(url.pathname)) {
    const canonicalPathname = url.pathname.replace(/\/+$/, '');
    return new Response(null, {
      status: 301,
      headers: {
        Location: `${canonicalPathname}${url.search}`,
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  const response = await next();
  if (routePattern.startsWith('/api/') || url.pathname.startsWith('/api/')) {
    const result = new Response(response.body, response);
    result.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return result;
  }

  return response;
}
