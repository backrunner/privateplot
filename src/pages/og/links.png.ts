import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { getSiteConfig } from '../../consts';
import { FriendLinkService } from '../../services/FriendLinkService';
import { serveCachedOgImage } from '../../services/OgCacheService';
import { buildLinksOgPayload, getOgCacheVersion } from '../../utils/og';
import { getSiteUrl } from '../../utils/seo';

const handleLinksOg: APIRoute = async ({ request, site }) => {
  const {
    SITE_TITLE,
    SITE_AUTHOR,
    AVATAR_URL,
    FRIEND_LINKS_TITLE,
    FRIEND_LINKS_DESCRIPTION,
  } = getSiteConfig(env);
  const siteUrl = getSiteUrl(env, site);
  const activeLinks = await new FriendLinkService(env.DB).getActive();

  const payload = buildLinksOgPayload({
    siteTitle: SITE_TITLE,
    title: FRIEND_LINKS_TITLE,
    description: FRIEND_LINKS_DESCRIPTION,
    author: SITE_AUTHOR,
    siteUrl,
    avatarUrl: AVATAR_URL,
    linkCount: activeLinks.length,
    cacheVersion: getOgCacheVersion(env),
  });

  return serveCachedOgImage({ request, siteUrl, env, payload });
};

export const GET = handleLinksOg;
export const HEAD = handleLinksOg;
