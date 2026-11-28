import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { z } from 'astro/zod';
import { ArticleService } from '../../../services/ArticleService';

import { handleApiError } from '../../../utils/api';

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

export const PUT: APIRoute = async ({ request }) => {
  try {
    const data = await request.json();
    const validatedData = createArticleSchema.parse(data);

    const articleService = new ArticleService(env.DB);
    const article = await articleService.create(validatedData);

    return article
      ? Response.json(article, { status: 201 })
      : Response.json({ error: 'Article slug already exists' }, { status: 409 });
  } catch (error) {
    return handleApiError(error);
  }
};

export const PATCH: APIRoute = async ({ request }) => {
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

    return new Response(JSON.stringify(article), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return handleApiError(error);
  }
};

export const DELETE: APIRoute = async ({ request }) => {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    const { id: validatedId } = idParamSchema.parse({ id });

    const articleService = new ArticleService(env.DB);
    const success = await articleService.delete(validatedId);

    if (!success) {
      return new Response(JSON.stringify({
        error: 'Article not found'
      }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response(null, { status: 204 });
  } catch (error) {
    return handleApiError(error);
  }
};
