import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { z } from 'astro/zod';
import { ArticleService } from '../../../services/ArticleService';
import { IndexNowService } from '../../../services/IndexNowService';
import { purgeOgTargets } from '../../../services/OgCacheService';

import { handleApiError } from '../../../utils/api';
import { articlePath } from '../../../utils/articlePage';
import { getSiteUrl } from '../../../utils/seo';

// Validation schemas
const createArticleSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  content: z.string().min(1, 'Content is required'),
  slug: z.string().regex(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u, 'Slug must be URL friendly').optional(),
  summary: z.string().optional(),
});

const updateArticleSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').optional(),
  content: z.string().optional(),
  summary: z.string().optional(),
}).refine(data => Object.keys(data).length > 0, 'At least one field is required');

const idParamSchema = z.object({
  id: z.string().min(1)
});

export const PUT: APIRoute = async ({ request, site, locals }) => {
  try {
    const data = await request.json();
    const validatedData = createArticleSchema.parse(data);

    const articleService = new ArticleService(env.DB);
    const article = await articleService.create(validatedData);

    if (!article) {
      return Response.json({ error: 'Article slug already exists' }, { status: 409 });
    }

    await purgeOgTargets(getSiteUrl(env, site), [
      { kind: 'site' },
      { kind: 'article', slug: article.slug },
    ]);
    new IndexNowService(env, site).notify([articlePath(article.slug), '/'], locals.cfContext);
    return Response.json(article, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
};

export const PATCH: APIRoute = async ({ request, site, locals }) => {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    const { id: validatedId } = idParamSchema.parse({ id });

    const data = await request.json();
    const validatedData = updateArticleSchema.parse(data);

    const articleService = new ArticleService(env.DB);
    const article = await articleService.update(validatedId, validatedData);

    if (!article) {
      return new Response(JSON.stringify({
        error: 'Article not found'
      }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    await purgeOgTargets(getSiteUrl(env, site), [
      { kind: 'article', slug: article.slug },
    ]);
    new IndexNowService(env, site).notify([articlePath(article.slug), '/'], locals.cfContext);
    return new Response(JSON.stringify(article), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return handleApiError(error);
  }
};

export const DELETE: APIRoute = async ({ request, site, locals }) => {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    const { id: validatedId } = idParamSchema.parse({ id });

    const articleService = new ArticleService(env.DB);
    const deletedSlug = await articleService.delete(validatedId);

    if (!deletedSlug) {
      return new Response(JSON.stringify({
        error: 'Article not found'
      }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    await purgeOgTargets(getSiteUrl(env, site), [
      { kind: 'site' },
      { kind: 'article', slug: deletedSlug },
    ]);
    new IndexNowService(env, site).notify([articlePath(deletedSlug), '/'], locals.cfContext);
    return new Response(null, { status: 204 });
  } catch (error) {
    return handleApiError(error);
  }
};
