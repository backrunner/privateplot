import { z } from 'astro/zod';

/**
 * Convert an error thrown by an API route into a JSON error response.
 * @param error The thrown error
 * @returns 400 for invalid input, 500 otherwise
 */
export function handleApiError(error: unknown): Response {
  if (error instanceof z.ZodError) {
    return Response.json({ error: 'Validation Error', details: error.issues }, { status: 400 });
  }
  if (error instanceof SyntaxError) {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  console.error('API Error:', error);
  return Response.json({ error: 'Internal Server Error' }, { status: 500 });
}
