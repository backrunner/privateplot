import type { D1Database } from '@cloudflare/workers-types';
import {
  OG_IMAGE_TYPE,
  articleOgPath,
  computeOgFingerprint,
  linksOgPath,
  siteOgPath,
  type OgPayload,
} from '../utils/og';
import { ArticleService } from './ArticleService';
import { renderOgImagePng } from './OgImageService';

export const OG_IMAGE_CACHE_NAME = 'og-image-cache';

const CACHE_API_TTL_SECONDS = 7 * 24 * 3600; // 7 days in Workers Cache API
const CACHE_CONTROL_IMMUTABLE = 'public, max-age=86400, s-maxage=604800, immutable';
const CACHE_CONTROL_CANONICAL = 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800';
const CACHE_CONTROL_STALE_VERSION = 'public, max-age=60, s-maxage=300';

export type OgCacheTarget =
  | { kind: 'site' }
  | { kind: 'links' }
  | { kind: 'article'; slug: string };

export interface OgCachePurgeResult {
  purged: number;
  requested: number;
  keys: string[];
}

function targetPaths(target: OgCacheTarget): { cachePath: string; publicPath: string; label: string } {
  switch (target.kind) {
    case 'site':
      return {
        cachePath: '/.privateplot-cache/og/site',
        publicPath: siteOgPath(),
        label: 'site',
      };
    case 'links':
      return {
        cachePath: '/.privateplot-cache/og/links',
        publicPath: linksOgPath(),
        label: 'links',
      };
    case 'article': {
      const encoded = target.slug.split('/').map(encodeURIComponent).join('/');
      return {
        cachePath: `/.privateplot-cache/og/article/${encoded}`,
        publicPath: articleOgPath(target.slug),
        label: `article:${target.slug}`,
      };
    }
  }
}

function payloadToTarget(payload: OgPayload): OgCacheTarget {
  switch (payload.kind) {
    case 'site':
      return { kind: 'site' };
    case 'links':
      return { kind: 'links' };
    case 'article':
      return { kind: 'article', slug: payload.slug };
  }
}

function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  return trimmed
    .split(',')
    .map(part => part.trim().replace(/^W\//i, ''))
    .includes(etag);
}

function resolveCacheControl(requestUrl: URL, fingerprint: string): string {
  const versionParam = requestUrl.searchParams.get('v');
  if (!versionParam) return CACHE_CONTROL_CANONICAL;
  return versionParam === fingerprint ? CACHE_CONTROL_IMMUTABLE : CACHE_CONTROL_STALE_VERSION;
}

function buildImageHeaders(params: {
  fingerprint: string;
  cacheControl: string;
  cacheStatus: 'HIT' | 'MISS' | 'REVALIDATED';
  contentLength?: number;
}): Headers {
  const headers = new Headers({
    'Content-Type': OG_IMAGE_TYPE,
    'Cache-Control': params.cacheControl,
    ETag: `"og-${params.fingerprint}"`,
    'X-OG-Hash': params.fingerprint,
    'X-OG-Cache': params.cacheStatus,
  });
  if (typeof params.contentLength === 'number') {
    headers.set('Content-Length', String(params.contentLength));
  }
  return headers;
}

/**
 * Serve a cached 1200x630 PNG OG image for the given payload, handling conditional
 * `If-None-Match` (304), `HEAD`, content-hash validation, and Cache API storage.
 */
export async function serveCachedOgImage(params: {
  request: Request;
  siteUrl: URL;
  env: object;
  payload: OgPayload;
}): Promise<Response> {
  const { request, siteUrl, env, payload } = params;
  const requestUrl = new URL(request.url);
  const fingerprint = await computeOgFingerprint(payload);
  const etag = `"og-${fingerprint}"`;
  const cacheControl = resolveCacheControl(requestUrl, fingerprint);
  const isHead = request.method === 'HEAD';

  if (matchesIfNoneMatch(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, {
      status: 304,
      headers: buildImageHeaders({
        fingerprint,
        cacheControl,
        cacheStatus: 'REVALIDATED',
      }),
    });
  }

  const { cachePath } = targetPaths(payloadToTarget(payload));
  const cacheKey = new URL(cachePath, siteUrl).href;

  let cache: Cache | undefined;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(OG_IMAGE_CACHE_NAME);
      const cached = await cache.match(cacheKey);
      if (cached && cached.headers.get('X-OG-Hash') === fingerprint) {
        const contentLengthHeader = cached.headers.get('Content-Length');
        const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
        const headers = buildImageHeaders({
          fingerprint,
          cacheControl,
          cacheStatus: 'HIT',
          contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
        });
        if (isHead) {
          await cached.body?.cancel();
          return new Response(null, { status: 200, headers });
        }
        return new Response(cached.body, { status: 200, headers });
      }
      if (cached) {
        await cached.body?.cancel();
      }
    } catch (error) {
      console.warn('Could not read OG image cache', error);
    }
  }

  let pngBytes: Uint8Array;
  try {
    pngBytes = await renderOgImagePng(payload, env, siteUrl);
  } catch (error) {
    console.error('Failed to render OG image:', error);
    throw error;
  }

  if (cache) {
    try {
      const cacheEntry = new Response(pngBytes.slice(0), {
        headers: {
          'Content-Type': OG_IMAGE_TYPE,
          'Content-Length': String(pngBytes.byteLength),
          'Cache-Control': `public, max-age=${CACHE_API_TTL_SECONDS}`,
          ETag: etag,
          'X-OG-Hash': fingerprint,
        },
      });
      await cache.put(cacheKey, cacheEntry);
    } catch (error) {
      console.warn('Could not write OG image cache', error);
    }
  }

  const headers = buildImageHeaders({
    fingerprint,
    cacheControl,
    cacheStatus: 'MISS',
    contentLength: pngBytes.byteLength,
  });
  return new Response(isHead ? null : new Uint8Array(pngBytes), { status: 200, headers });
}

function deduplicateTargets(targets: OgCacheTarget[]): OgCacheTarget[] {
  const seen = new Set<string>();
  const unique: OgCacheTarget[] = [];
  for (const target of targets) {
    const key = target.kind === 'article' ? `article:${target.slug}` : target.kind;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(target);
  }
  return unique;
}

/**
 * Purge specific OG image targets from the Worker Cache API (and default edge cache if available).
 */
export async function purgeOgTargets(siteUrl: URL, rawTargets: OgCacheTarget[]): Promise<OgCachePurgeResult> {
  const targets = deduplicateTargets(rawTargets);
  const labels = targets.map(t => targetPaths(t).label);

  if (!targets.length || typeof caches === 'undefined') {
    return { purged: 0, requested: targets.length, keys: labels };
  }

  let purged = 0;
  try {
    const cache = await caches.open(OG_IMAGE_CACHE_NAME);
    const defaultCandidate = Reflect.get(caches, 'default');
    const defaultCache =
      defaultCandidate && typeof defaultCandidate === 'object' && 'delete' in defaultCandidate
        ? (defaultCandidate as Cache)
        : undefined;

    const results = await Promise.all(
      targets.map(async (target) => {
        const { cachePath, publicPath } = targetPaths(target);
        const internalKey = new URL(cachePath, siteUrl).href;
        const deletedInternal = await cache.delete(internalKey).catch(() => false);

        if (defaultCache) {
          const publicKey = new URL(publicPath, siteUrl).href;
          await defaultCache.delete(publicKey).catch(() => false);
        }

        return deletedInternal;
      }),
    );

    purged = results.filter(Boolean).length;
  } catch (error) {
    console.warn('Could not purge OG image cache', error);
  }

  return {
    purged,
    requested: targets.length,
    keys: labels,
  };
}

/**
 * Purge all OG image cache entries across site, links, and every article currently stored in D1.
 */
export async function purgeAllOgCache(db: D1Database, siteUrl: URL): Promise<OgCachePurgeResult> {
  const articles = await new ArticleService(db).listMetadata();
  const targets: OgCacheTarget[] = [
    { kind: 'site' },
    { kind: 'links' },
    ...articles.map(article => ({ kind: 'article' as const, slug: article.slug })),
  ];
  return purgeOgTargets(siteUrl, targets);
}
