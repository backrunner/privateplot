// Third-party imports
import { count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'astro/zod';
import type { D1Database } from '@cloudflare/workers-types';
import type { Article } from '../types/article';
import { getDb } from '../db';
import { articles, type NewArticle } from '../db/schema';
import { splitFrontmatter } from '../../shared/frontmatter';
import { generateSlug, extractSummary } from '../utils/article';
import { ARTICLE_PAGE_SIZE, type ArticleCursor } from '../utils/articlePage';

const metadataColumns = {
  id: articles.id,
  title: articles.title,
  slug: articles.slug,
  summary: articles.summary,
  createdDate: articles.createdDate,
  updatedDate: articles.updatedDate,
};

export class ArticleService {
  private db;

  constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  private async extractMetaFromContent(content: string): Promise<{ meta: Record<string, unknown> | null; content: string }> {
    const { yaml, body } = splitFrontmatter(content);
    if (yaml === undefined) return { meta: null, content: body };

    try {
      const { load } = await import('js-yaml');
      const data = load(yaml);
      // Two Markdown thematic breaks can also surround an ordinary paragraph.
      if (data != null && (typeof data !== 'object' || Array.isArray(data))) return { meta: null, content };
      const meta = Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !key.startsWith('privateplot-')));
      JSON.stringify(meta); // D1 metadata cannot represent cyclic YAML aliases.

      return {
        meta: Object.keys(meta).length ? meta : null,
        content: body,
      };
    } catch {
      throw new z.ZodError([{ code: 'custom', path: ['content'], message: 'Invalid article frontmatter' }]);
    }
  }

  public async listPage(page: number, { before, includeTotal = false }: { before?: ArticleCursor; includeTotal?: boolean } = {}) {
    const cursor = page > 1 ? before : undefined;
    const query = this.db.select(metadataColumns).from(articles)
      .where(cursor && sql`(${articles.createdDate}, ${articles.id}) < (${cursor.createdDate.getTime()}, ${cursor.id})`)
      .orderBy(desc(articles.createdDate), desc(articles.id))
      .limit(ARTICLE_PAGE_SIZE + 1)
      .offset(cursor ? 0 : (page - 1) * ARTICLE_PAGE_SIZE);

    const [rows, counts] = includeTotal
      ? await this.db.batch([query, this.db.select({ total: count() }).from(articles)])
      : [await query, undefined];
    return { items: rows.slice(0, ARTICLE_PAGE_SIZE), hasMore: rows.length > ARTICLE_PAGE_SIZE, total: counts?.[0].total };
  }

  /**
   * Count total published articles.
   */
  public async count(): Promise<number> {
    const [row] = await this.db.select({ total: count() }).from(articles);
    return row?.total ?? 0;
  }

  /**
   * List all articles with metadata only (no content/rendered)
   * Use this for listing pages where full content is not needed
   */
  async listMetadata() {
    return this.db
      .select(metadataColumns)
      .from(articles)
      .orderBy(desc(articles.createdDate), desc(articles.id));
  }

  /**
   * Get a single article by slug
   * Note: Articles are pre-rendered during create/update, no runtime rendering needed
   */
  async getBySlug(slug: string): Promise<Article | undefined> {
    const results = await this.db
      .select()
      .from(articles)
      .where(eq(articles.slug, slug))
      .limit(1);

    return results[0];
  }

  /**
   * Create a new article
   */
  async create(article: Omit<Article, 'id' | 'createdDate' | 'updatedDate' | 'slug' | 'summary' | 'rendered' | 'meta'> & {
    summary?: string | null | undefined;
    slug?: string;
  }): Promise<Article | undefined> {
    const { getMarkdownRenderer } = await import('../utils/markdown');
    const markdownRenderer = await getMarkdownRenderer();

    const { meta, content } = await this.extractMetaFromContent(article.content);

    const newArticle = {
      ...article,
      content,
      slug: article.slug || generateSlug(article.title),
      summary: article.summary ?? extractSummary(content),
      rendered: markdownRenderer.render(content),
      meta,
    };

    const [created] = await this.db.insert(articles).values(newArticle)
      .onConflictDoNothing({ target: articles.slug }).returning();
    return created;
  }

  /**
   * Update an existing article
   */
  async update(id: string, article: Partial<Omit<Article, 'id' | 'createdDate' | 'slug' | 'summary' | 'updatedDate' | 'rendered' | 'meta'>> & {
    summary?: string | null;
  }): Promise<Article | undefined> {
    const { summary, ...changes } = article;
    const updateData: Partial<NewArticle> = { ...changes, updatedDate: new Date() };
    if (summary != null) updateData.summary = summary;

    if (article.content !== undefined) {
      const { getMarkdownRenderer } = await import('../utils/markdown');
      const markdownRenderer = await getMarkdownRenderer();
      const { meta, content } = await this.extractMetaFromContent(article.content);
      updateData.content = content;
      updateData.meta = meta;
      updateData.rendered = markdownRenderer.render(content);

      // Generate new summary if content is updated and summary is not provided
      if (summary == null) {
        updateData.summary = extractSummary(content);
      }
    }

    const results = await this.db
      .update(articles)
      .set(updateData)
      .where(eq(articles.id, id))
      .returning();

    return results[0];
  }

  /**
   * Delete an article by id and return its deleted slug when found
   */
  public async delete(id: string): Promise<string | undefined> {
    const results = await this.db
      .delete(articles)
      .where(eq(articles.id, id))
      .returning({ slug: articles.slug });

    return results[0]?.slug;
  }
}
