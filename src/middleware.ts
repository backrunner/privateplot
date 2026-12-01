import { defineMiddleware, sequence } from 'astro:middleware';
import { internalAuth } from './middleware/internalAuth';
import { cors } from './middleware/cors';
import { seoHeaders } from './middleware/seo';

// Run SEO canonical redirects/headers first, then CORS and internal auth
export const onRequest = defineMiddleware(sequence(seoHeaders, cors, internalAuth));
