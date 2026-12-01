import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { RSSService } from '../services/RSSService';
import { getSiteConfig } from '../consts';
import { getSiteUrl } from '../utils/seo';

export const GET: APIRoute = async ({ site }) => {
  const settings = getSiteConfig(env);
  const rssService = new RSSService({
    ...settings,
    DB: env.DB,
  });
  return await rssService.generateFeed(getSiteUrl(env, site));
};
