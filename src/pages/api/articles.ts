import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { ArticleService } from '../../services/ArticleService';

import { readArticleCursor, readArticlePage } from '../../utils/articlePage';

export const GET: APIRoute = async ({ url }) => {
  const articleService = new ArticleService(env.DB);
  const { items, hasMore, total } = await articleService.listPage(readArticlePage(url), {
    before: readArticleCursor(url), includeTotal: true,
  });

  const articles = items.map(article => ({
    id: article.id,
    title: article.title,
    summary: article.summary,
    createdAt: article.createdDate.toISOString(),
    updatedAt: article.updatedDate?.toISOString() ?? '',
    slug: article.slug,
  }));

  return Response.json({ articles, hasMore, total }, {
    headers: { 'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600' },
  });
};
