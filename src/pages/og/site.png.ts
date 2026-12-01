import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { getSiteConfig } from '../../consts';
import { ArticleService } from '../../services/ArticleService';
import { serveCachedOgImage } from '../../services/OgCacheService';
import { buildSiteOgPayload, getOgCacheVersion } from '../../utils/og';
import { getSiteUrl } from '../../utils/seo';

const handleSiteOg: APIRoute = async ({ request, site }) => {
  const { SITE_TITLE, SITE_DESCRIPTION, SITE_AUTHOR, AVATAR_URL } = getSiteConfig(env);
  const siteUrl = getSiteUrl(env, site);
  const articleCount = await new ArticleService(env.DB).count();

  const payload = buildSiteOgPayload({
    siteTitle: SITE_TITLE,
    description: SITE_DESCRIPTION,
    author: SITE_AUTHOR,
    siteUrl,
    avatarUrl: AVATAR_URL,
    articleCount,
    cacheVersion: getOgCacheVersion(env),
  });

  return serveCachedOgImage({ request, siteUrl, env, payload });
};

export const GET = handleSiteOg;
export const HEAD = handleSiteOg;
