import { XMLValidator } from '../utils/xml';

const XML_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

/** Cache derived XML under the canonical site and the exact data used to generate it. */
export async function cachedXml(
  namespace: 'rss' | 'sitemap',
  site: URL,
  inputs: unknown,
  generate: () => Promise<Response> | Response,
): Promise<Response> {
  const contentType = namespace === 'rss'
    ? 'application/rss+xml; charset=utf-8'
    : 'application/xml; charset=utf-8';
  const buildResponse = (body: BodyInit | null, status = 200) => new Response(body, {
    status,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': XML_CACHE_CONTROL,
    },
  });

  if (typeof caches === 'undefined') {
    const response = await generate();
    return response.ok ? buildResponse(response.body, response.status) : response;
  }

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(inputs)));
  const key = new URL(`/.privateplot-cache/${namespace}/${new Uint8Array(digest).toHex()}`, site);
  let cache: Cache | undefined;
  try {
    cache = await caches.open(`${namespace}-cache`);
    const cached = await cache.match(key.href);
    if (cached) return buildResponse(cached.body);
  } catch (error) {
    console.warn('Could not read XML cache', error);
  }

  const response = await generate();
  if (!response.ok) return response;

  const xml = await response.text();
  if (cache) {
    try {
      const expected = namespace === 'rss'
        ? { rootElement: 'rss', requiredElements: ['channel', 'title'] }
        : { rootElement: 'urlset' };
      if (XMLValidator.isValid(xml, expected)) {
        await cache.put(key.href, new Response(xml, {
          headers: { 'Cache-Control': 'max-age=3600', 'Content-Type': contentType },
        }));
      }
    } catch (error) {
      console.warn('Could not cache XML', error);
    }
  }
  return buildResponse(xml, response.status);
}
