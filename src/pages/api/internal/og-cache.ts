import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { z } from 'astro/zod';
import {
  purgeAllOgCache,
  purgeOgTargets,
  type OgCacheTarget,
} from '../../../services/OgCacheService';
import { handleApiError } from '../../../utils/api';
import { getSiteUrl } from '../../../utils/seo';

const purgeRequestSchema = z.object({
  all: z.boolean().optional(),
  targets: z.array(z.enum(['site', 'links'])).optional(),
  slugs: z.array(z.string().trim().min(1)).optional(),
}).optional();

/**
 * Purge cached OG images.
 * - Send empty body, `{}`, or `{ "all": true }` to clear site, links, and all article OG caches.
 * - Pass `{ "targets": ["site", "links"], "slugs": ["my-article"] }` to clear specific entries.
 */
const handlePurge: APIRoute = async ({ request, site }) => {
  try {
    const rawBody = (await request.text()).trim();
    const parsed = purgeRequestSchema.parse(rawBody ? JSON.parse(rawBody) : undefined);
    const siteUrl = getSiteUrl(env, site);

    const hasExplicitSelection = Boolean(parsed?.targets?.length || parsed?.slugs?.length);
    if (!parsed || parsed.all || !hasExplicitSelection) {
      const result = await purgeAllOgCache(env.DB, siteUrl);
      return Response.json({ ok: true, scope: 'all', ...result });
    }

    const targets: OgCacheTarget[] = [
      ...(parsed.targets ?? []).map(kind => ({ kind }) as OgCacheTarget),
      ...(parsed.slugs ?? []).map(slug => ({ kind: 'article' as const, slug })),
    ];
    const result = await purgeOgTargets(siteUrl, targets);
    return Response.json({ ok: true, scope: 'selected', ...result });
  } catch (error) {
    return handleApiError(error);
  }
};

export const DELETE = handlePurge;
export const POST = handlePurge;
