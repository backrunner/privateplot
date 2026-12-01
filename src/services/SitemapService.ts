import { ArticleService } from './ArticleService';
import { FriendLinkService } from './FriendLinkService';
import { cachedXml } from './CacheService';
import { articlePath } from '../utils/articlePage';
import { isValidDate } from '../utils/date';
import { XMLValidator } from '../utils/xml';

/**
 * Interface for static page entries in the sitemap
 */
export interface StaticPage {
  /** The path of the page relative to the site root (e.g., '/' for homepage) */
  path: string;
  /** The priority of the page (0.0 to 1.0) */
  priority: number;
  /** How frequently the page is likely to change */
  changefreq: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  /** The last modified date of the page */
  lastmod?: Date;
}

function getLatestDate(dates: Array<Date | undefined>): Date | undefined {
  let latest: Date | undefined;
  for (const date of dates) {
    if (!date || !isValidDate(date)) continue;
    if (!latest || date.getTime() > latest.getTime()) latest = date;
  }
  return latest;
}

export class SitemapService {
  private articleService: ArticleService;
  private friendLinkService: FriendLinkService;

  public constructor(env: Env) {
    this.articleService = new ArticleService(env.DB);
    this.friendLinkService = new FriendLinkService(env.DB);
  }

  public async generateSitemap(siteUrl: URL): Promise<Response> {
    const [articleRows, activeLinks] = await Promise.all([
      this.articleService.listMetadata(),
      this.friendLinkService.getActive(),
    ]);

    const articles = articleRows.map(({ slug, createdDate, updatedDate }) => ({
      slug,
      lastmod: getLatestDate([updatedDate, createdDate]),
    }));

    const staticPages: StaticPage[] = [
      {
        path: '/',
        priority: 1.0,
        changefreq: 'daily',
        lastmod: getLatestDate(articles.map(article => article.lastmod)),
      },
      {
        path: '/links',
        priority: 0.5,
        changefreq: 'monthly',
        lastmod: getLatestDate(activeLinks.map(link => getLatestDate([link.updatedDate, link.createdDate]))),
      },
    ];

    return cachedXml('sitemap', siteUrl, [siteUrl.href, staticPages, articles], () =>
      new Response(this.generateSitemapXML(siteUrl, staticPages, articles), {
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      })
    );
  }

  /**
   * Generate the XML sitemap content
   * @param siteUrl The base URL of the site
   * @param staticPages List of static pages to include in the sitemap
   * @param articles List of articles to include in the sitemap
   * @returns XML string of the sitemap
   */
  private generateSitemapXML(
    siteUrl: URL,
    staticPages: StaticPage[],
    articles: { slug: string; lastmod?: Date }[],
  ): string {
    const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
    const urlsetOpen = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
    const urlsetClose = '</urlset>';

    const entries: string[] = [];

    for (const page of staticPages) {
      const url = new URL(page.path, siteUrl).href;
      const lines = [
        '  <url>',
        `    <loc>${XMLValidator.escape(url)}</loc>`,
        ...(page.lastmod ? [`    <lastmod>${page.lastmod.toISOString()}</lastmod>`] : []),
        `    <changefreq>${page.changefreq}</changefreq>`,
        `    <priority>${page.priority.toFixed(1)}</priority>`,
        '  </url>',
      ];
      entries.push(lines.join('\n'));
    }

    for (const article of articles) {
      const url = new URL(articlePath(article.slug), siteUrl).href;
      const lines = [
        '  <url>',
        `    <loc>${XMLValidator.escape(url)}</loc>`,
        ...(article.lastmod ? [`    <lastmod>${article.lastmod.toISOString()}</lastmod>`] : []),
        '    <changefreq>weekly</changefreq>',
        '    <priority>0.8</priority>',
        '  </url>',
      ];
      entries.push(lines.join('\n'));
    }

    return `${xmlHeader}\n${urlsetOpen}\n${entries.join('\n')}\n${urlsetClose}`;
  }
}
