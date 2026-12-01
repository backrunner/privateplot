import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { FriendLinkService, createFriendLinkSchema } from '../../../services/FriendLinkService';
import { IndexNowService } from '../../../services/IndexNowService';
import { purgeOgTargets } from '../../../services/OgCacheService';
import { handleApiError } from '../../../utils/api';
import { getSiteUrl } from '../../../utils/seo';

export const GET: APIRoute = async () => {
  try {
    return Response.json(await new FriendLinkService(env.DB).getAll());
  } catch (error) {
    return handleApiError(error);
  }
};

export const POST: APIRoute = async ({ request, site, locals }) => {
  try {
    const data = createFriendLinkSchema.parse(await request.json());
    const link = await new FriendLinkService(env.DB).create(data);
    if (link.status === 'active') {
      await purgeOgTargets(getSiteUrl(env, site), [{ kind: 'links' }]);
      new IndexNowService(env, site).notify(['/links'], locals.cfContext);
    }
    return Response.json(link, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
};
