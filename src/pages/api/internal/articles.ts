import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { ArticleService } from '../../../services/ArticleService';

export const GET: APIRoute = async () => {
  const articleService = new ArticleService(env.DB);
  const articles = await articleService.listMetadata();

  const simplifiedArticles = articles.map(article => ({
    id: article.id,
    title: article.title,
    createdAt: new Date(article.createdDate).toISOString(),
    updatedAt: article.updatedDate ? new Date(article.updatedDate).toISOString() : null,
  }));

  return new Response(JSON.stringify({
    articles: simplifiedArticles,
    total: articles.length
  }), {
    headers: {
      'Content-Type': 'application/json'
    }
  });
};
