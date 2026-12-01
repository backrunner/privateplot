import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { getSiteUrl } from '../utils/seo';

const BLOCKED_AI_BOTS = [
  'GPTBot',
  'ChatGPT-User',
  'Google-Extended',
  'CCBot',
  'anthropic-ai',
  'Claude-Web',
  'Omgilibot',
  'Omgili',
  'FacebookBot',
];

export const GET: APIRoute = ({ site }) => {
  const siteUrl = getSiteUrl(env, site);
  const sitemapUrl = new URL('/sitemap.xml', siteUrl).href;

  const lines = [
    '# Block AI scrapers and crawlers',
    ...BLOCKED_AI_BOTS.flatMap(bot => [`User-agent: ${bot}`, 'Disallow: /', '']),
    '# Allow search engines on public pages, disallow API endpoints',
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    '',
    `Sitemap: ${sitemapUrl}`,
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    },
  });
};
