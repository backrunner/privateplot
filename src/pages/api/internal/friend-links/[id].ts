import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { FriendLinkService, updateFriendLinkSchema } from '../../../../services/FriendLinkService';
import { IndexNowService } from '../../../../services/IndexNowService';
import { purgeOgTargets } from '../../../../services/OgCacheService';
import { handleApiError } from '../../../../utils/api';
import { getSiteUrl } from '../../../../utils/seo';

const notFound = (): Response => Response.json({ error: 'Friend link not found' }, { status: 404 });

export const GET: APIRoute = async ({ params }) => {
  try {
    const link = params.id && await new FriendLinkService(env.DB).getById(params.id);
    return link ? Response.json(link) : notFound();
  } catch (error) {
    return handleApiError(error);
  }
};

export const PUT: APIRoute = async ({ params, request, site, locals }) => {
  try {
    const data = updateFriendLinkSchema.parse(await request.json());
    const link = params.id && await new FriendLinkService(env.DB).update(params.id, data);
    if (!link) return notFound();
    await purgeOgTargets(getSiteUrl(env, site), [{ kind: 'links' }]);
    new IndexNowService(env, site).notify(['/links'], locals.cfContext);
    return Response.json(link);
  } catch (error) {
    return handleApiError(error);
  }
};

export const DELETE: APIRoute = async ({ params, site, locals }) => {
  try {
    const deleted = params.id && await new FriendLinkService(env.DB).delete(params.id);
    if (!deleted) return notFound();
    await purgeOgTargets(getSiteUrl(env, site), [{ kind: 'links' }]);
    new IndexNowService(env, site).notify(['/links'], locals.cfContext);
    return new Response(null, { status: 204 });
  } catch (error) {
    return handleApiError(error);
  }
};
