import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { z } from 'astro/zod';
import { ArticleService } from '../../../services/ArticleService';
import { IndexNowService } from '../../../services/IndexNowService';
import { handleApiError } from '../../../utils/api';
import { articlePath } from '../../../utils/articlePage';

const indexNowRequestSchema = z.object({
  urls: z.array(z.string().trim().min(1)).min(1).optional(),
}).optional();

/**
 * Manually trigger IndexNow URL submission.
 * - Pass `{ "urls": ["/article/foo", "/"] }` to submit specific same-host URLs/paths.
 * - Send an empty body or `{}` to submit all public URLs (`/`, `/links`, and all articles).
 */
export const POST: APIRoute = async ({ request, site }) => {
  try {
    const indexNow = new IndexNowService(env, site);
    if (!indexNow.isEnabled()) {
      return Response.json(
        { enabled: false, error: 'IndexNow is not configured. Set INDEXNOW_KEY to enable it.' },
        { status: 503 },
      );
    }

    const rawBody = (await request.text()).trim();
    const parsed = indexNowRequestSchema.parse(rawBody ? JSON.parse(rawBody) : undefined);

    let targets: string[];
    if (parsed?.urls) {
      targets = indexNow.resolveUrls(parsed.urls);
      if (!targets.length) {
        return Response.json(
          { enabled: true, error: 'No valid same-host URLs provided' },
          { status: 400 },
        );
      }
    } else {
      const articles = await new ArticleService(env.DB).listMetadata();
      targets = ['/', '/links', ...articles.map(article => articlePath(article.slug))];
    }

    const result = await indexNow.submit(targets);
    return Response.json(result, { status: result.ok ? 200 : 502 });
  } catch (error) {
    return handleApiError(error);
  }
};
