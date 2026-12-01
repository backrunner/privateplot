import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { SitemapService } from '../services/SitemapService';
import { getSiteUrl } from '../utils/seo';

/**
 * Generates the sitemap.xml file for the site
 * This endpoint uses the SitemapService to generate a sitemap with both static pages and articles
 */
export const GET: APIRoute = async ({ site }) => {
  try {
    const sitemapService = new SitemapService(env);

    // Generate the sitemap using the SitemapService
    return await sitemapService.generateSitemap(getSiteUrl(env, site));
  } catch (error) {
    console.error('Error generating sitemap:', error);

    // Return a basic error response if something goes wrong
    return new Response('Error generating sitemap', {
      status: 500,
      headers: {
        'Content-Type': 'text/plain',
      },
    });
  }
};
