import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { FriendLinkService, updateFriendLinkSchema } from '../../../../services/FriendLinkService';
import { handleApiError } from '../../../../utils/api';

const notFound = (): Response => Response.json({ error: 'Friend link not found' }, { status: 404 });

export const GET: APIRoute = async ({ params }) => {
  try {
    const link = params.id && await new FriendLinkService(env.DB).getById(params.id);
    return link ? Response.json(link) : notFound();
  } catch (error) {
    return handleApiError(error);
  }
};

export const PUT: APIRoute = async ({ params, request }) => {
  try {
    const data = updateFriendLinkSchema.parse(await request.json());
    const link = params.id && await new FriendLinkService(env.DB).update(params.id, data);
    return link ? Response.json(link) : notFound();
  } catch (error) {
    return handleApiError(error);
  }
};

export const DELETE: APIRoute = async ({ params }) => {
  try {
    const deleted = params.id && await new FriendLinkService(env.DB).delete(params.id);
    return deleted ? new Response(null, { status: 204 }) : notFound();
  } catch (error) {
    return handleApiError(error);
  }
};
