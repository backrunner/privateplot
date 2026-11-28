import type { RuntimeConsts } from '../consts';
import rss from '@astrojs/rss';
import { articlePath } from '../utils/articlePage';
import { ArticleService } from './ArticleService';
import { cachedXml } from './CacheService';

type RSSConfig = Pick<RuntimeConsts, 'SITE_TITLE' | 'SITE_DESCRIPTION'> & Pick<Env, 'DB'>;

export class RSSService {
  private articleService: ArticleService;
  private readonly env: RSSConfig;

  public constructor(env: RSSConfig) {
    this.articleService = new ArticleService(env.DB);
    this.env = env;
  }

  public async generateFeed(siteUrl: URL): Promise<Response> {
    const articles = await this.articleService.listMetadata();
    const options = {
      title: this.env.SITE_TITLE,
      description: this.env.SITE_DESCRIPTION,
      site: siteUrl,
      items: articles.map(article => ({
        title: article.title,
        description: article.summary,
        link: articlePath(article.slug) + '/',
        pubDate: article.createdDate,
      })),
    };
    return cachedXml('rss', siteUrl, options, () => rss(options));
  }
}
