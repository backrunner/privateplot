import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { FriendLinkService, createFriendLinkSchema } from '../../../services/FriendLinkService';
import { handleApiError } from '../../../utils/api';

export const GET: APIRoute = async () => {
  try {
    return Response.json(await new FriendLinkService(env.DB).getAll());
  } catch (error) {
    return handleApiError(error);
  }
};

export const POST: APIRoute = async ({ request }) => {
  try {
    const data = createFriendLinkSchema.parse(await request.json());
    return Response.json(await new FriendLinkService(env.DB).create(data), { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
};
