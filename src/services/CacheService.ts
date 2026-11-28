import { XMLValidator } from '../utils/xml';

/** Cache derived XML under the canonical site and the exact data used to generate it. */
export async function cachedXml(
  namespace: 'rss' | 'sitemap',
  site: URL,
  inputs: unknown,
  generate: () => Promise<Response> | Response,
): Promise<Response> {
  if (typeof caches === 'undefined') return generate();

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(inputs)));
  const key = new URL(`/.privateplot-cache/${namespace}/${new Uint8Array(digest).toHex()}`, site);
  let cache: Cache | undefined;
  try {
    cache = await caches.open(`${namespace}-cache`);
    const cached = await cache.match(key.href);
    if (cached) return new Response(cached.body, { headers: { 'Content-Type': 'application/xml' } });
  } catch (error) {
    console.warn('Could not read XML cache', error);
  }

  const response = await generate();
  if (cache && response.ok) {
    try {
      const xml = await response.clone().text();
      const expected = namespace === 'rss'
        ? { rootElement: 'rss', requiredElements: ['channel', 'title'] }
        : { rootElement: 'urlset' };
      if (XMLValidator.isValid(xml, expected)) {
        await cache.put(key.href, new Response(xml, {
          headers: { 'Cache-Control': 'max-age=3600', 'Content-Type': 'application/xml' },
        }));
      }
    } catch (error) {
      console.warn('Could not cache XML', error);
    }
  }
  return response;
}
