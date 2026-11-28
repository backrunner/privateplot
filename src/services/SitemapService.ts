import { ArticleService } from './ArticleService';
import { cachedXml } from './CacheService';
import { articlePath } from '../utils/articlePage';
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

export class SitemapService {
  private articleService: ArticleService;
  private staticPages: StaticPage[];

  public constructor(env: Env) {
    this.articleService = new ArticleService(env.DB);

    // Default static pages
    this.staticPages = [
      {
        path: '/',
        priority: 1.0,
        changefreq: 'daily',
      },
      {
        path: '/links',
        priority: 0.5,
        changefreq: 'monthly',
      },
    ];
  }

  public async generateSitemap(siteUrl: URL): Promise<Response> {
    const articles = (await this.articleService.listMetadata()).map(({ slug, updatedDate }) => ({ slug, updatedDate }));
    return cachedXml('sitemap', siteUrl, [siteUrl, this.staticPages, articles], () =>
      new Response(this.generateSitemapXML(siteUrl, articles), {
        headers: { 'Content-Type': 'application/xml' },
      })
    );
  }

  /**
   * Generate the XML sitemap content
   * @param siteUrl The base URL of the site
   * @param articles List of articles to include in the sitemap
   * @returns XML string of the sitemap
   */
  private generateSitemapXML(siteUrl: URL, articles: { slug: string; updatedDate: Date }[]): string {
    const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
    const urlsetOpen = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
    const urlsetClose = '</urlset>';

    let urlEntries = '';

    // Add static pages first
    for (const page of this.staticPages) {
      const url = new URL(page.path, siteUrl).toString();
      const lastmod = page.lastmod ? `<lastmod>${page.lastmod.toISOString()}</lastmod>` : '';

      urlEntries += `
  <url>
    <loc>${XMLValidator.escape(url)}</loc>
    ${lastmod}
    <changefreq>${page.changefreq}</changefreq>
    <priority>${page.priority.toFixed(1)}</priority>
  </url>`;
    }

    // Add article pages
    for (const article of articles) {
      const url = new URL(articlePath(article.slug) + '/', siteUrl).toString();
      const lastmod = article.updatedDate;

      urlEntries += `
  <url>
    <loc>${XMLValidator.escape(url)}</loc>
    <lastmod>${lastmod.toISOString()}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.6</priority>
  </url>`;
    }

    return `${xmlHeader}
${urlsetOpen}${urlEntries}
${urlsetClose}`;
  }
}
