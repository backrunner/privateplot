import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { getSiteConfig } from '../../../consts';
import { ArticleService } from '../../../services/ArticleService';
import { serveCachedOgImage } from '../../../services/OgCacheService';
import { buildArticleOgPayload, getOgCacheVersion } from '../../../utils/og';
import {
  extractArticleDescription,
  extractArticleSection,
  extractArticleTags,
  getSiteUrl,
} from '../../../utils/seo';

const handleArticleOg: APIRoute = async ({ params, request, site }) => {
  const rawParam = params.slug;
  if (!rawParam || !rawParam.endsWith('.png')) {
    return new Response('Not Found', { status: 404 });
  }

  const slug = rawParam.slice(0, -'.png'.length);
  if (!slug) {
    return new Response('Not Found', { status: 404 });
  }

  const article = await new ArticleService(env.DB).getBySlug(slug);
  if (!article) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const { SITE_TITLE, SITE_DESCRIPTION, SITE_AUTHOR, AVATAR_URL } = getSiteConfig(env);
  const siteUrl = getSiteUrl(env, site);
  const description = extractArticleDescription(article, SITE_DESCRIPTION);
  const section = extractArticleSection(article.meta);
  const tags = extractArticleTags(article.meta);
  const author = (typeof article.meta?.author === 'string' && article.meta.author.trim()) || SITE_AUTHOR;

  const payload = buildArticleOgPayload({
    slug: article.slug,
    siteTitle: SITE_TITLE,
    title: article.title,
    description,
    author,
    siteUrl,
    avatarUrl: AVATAR_URL,
    createdDate: article.createdDate,
    section,
    tags,
    cacheVersion: getOgCacheVersion(env),
  });

  return serveCachedOgImage({ request, siteUrl, env, payload });
};

export const GET = handleArticleOg;
export const HEAD = handleArticleOg;
