import { SITE_URL as DEFAULT_SITE_URL } from '../consts';
import { extractSummary, stripMarkdownToPlainText } from './article';
import { articlePath } from './articlePage';
import { isValidDate } from './date';
import { OG_IMAGE_HEIGHT, OG_IMAGE_TYPE, OG_IMAGE_WIDTH } from './og';
import { httpUrl } from './url';

const LANG_TAG_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i;
const JAPANESE_KANA_PATTERN = /[\u3040-\u309F\u30A0-\u30FF]/g;
const KOREAN_HANGUL_PATTERN = /[\uAC00-\uD7AF]/g;
const CJK_IDEOGRAPH_PATTERN = /[\u4E00-\u9FFF]/g;
const NON_CJK_WORD_PATTERN = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

const DEFAULT_OG_LOCALE_BY_LANG: Record<string, string> = {
  en: 'en_US',
  zh: 'zh_CN',
  ja: 'ja_JP',
  ko: 'ko_KR',
  fr: 'fr_FR',
  de: 'de_DE',
  es: 'es_ES',
  pt: 'pt_BR',
  ru: 'ru_RU',
};

export interface ArticleImageInfo {
  url: URL;
  isCustom: boolean;
  isGenerated?: boolean;
  alt?: string;
  width?: number;
  height?: number;
  type?: string;
}

export interface SeoArticleMeta {
  publishedTime: Date;
  modifiedTime?: Date;
  author?: string;
  section?: string;
  tags?: string[];
}

export interface SeoProps {
  title: string;
  description?: string;
  keywords?: string[];
  author?: string;
  canonicalUrl?: URL;
  prevUrl?: URL;
  nextUrl?: URL;
  robots?: string;
  noindex?: boolean;
  ogType?: 'website' | 'article';
  ogImage?: URL;
  ogImageAlt?: string;
  ogImageWidth?: number;
  ogImageHeight?: number;
  ogImageType?: string;
  twitterCard?: 'summary' | 'summary_large_image';
  twitterHandle?: string;
  siteTitle: string;
  siteUrl: URL;
  lang: string;
  article?: SeoArticleMeta;
  jsonLd?: Record<string, unknown>;
}

/**
 * Resolve the canonical site origin, preferring a valid runtime SITE_URL binding,
 * then Astro's build-time `site`, then the default SITE_URL constant.
 */
export function getSiteUrl(env: object, astroSite?: URL): URL {
  const runtimeValue = Reflect.get(env, 'SITE_URL');
  const runtimeUrl = typeof runtimeValue === 'string' ? httpUrl(runtimeValue.trim()) : undefined;
  if (runtimeUrl) return runtimeUrl;
  return astroSite ?? new URL(DEFAULT_SITE_URL);
}

/**
 * Normalize comma-separated or array-valued tag lists with case-insensitive deduplication.
 */
export function normalizeTagList(value: unknown): string[] {
  const rawItems: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') rawItems.push(...item.split(/[,，]/));
    }
  } else if (typeof value === 'string') {
    rawItems.push(...value.split(/[,，]/));
  }

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of rawItems) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(trimmed);
  }
  return tags;
}

/**
 * Extract deduplicated keywords/tags from article frontmatter metadata.
 */
export function extractArticleTags(meta?: Record<string, unknown> | null): string[] {
  if (!meta) return [];
  return normalizeTagList([
    ...normalizeTagList(meta.keywords),
    ...normalizeTagList(meta.tags),
  ]);
}

/**
 * Extract an optional section/category name from article frontmatter metadata.
 */
export function extractArticleSection(meta?: Record<string, unknown> | null): string | undefined {
  const value = meta?.section ?? meta?.category;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/**
 * Cleanly truncate plain text for meta descriptions without cutting mid-word where avoidable.
 */
export function truncateMetaDescription(text: string, maxLength = 160): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;

  const slice = normalized.slice(0, maxLength - 1);
  const boundary = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('. '),
    slice.lastIndexOf('，'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf(', '),
    slice.lastIndexOf(' '),
  );

  const cut = boundary > Math.floor(maxLength * 0.5)
    ? slice.slice(0, boundary + (slice[boundary] === ' ' ? 0 : 1)).trimEnd()
    : slice.trimEnd();
  return `${cut}…`;
}

/**
 * Derive a clean SEO meta description for an article from frontmatter description,
 * stored summary, stripped Markdown content, or site fallback.
 */
export function extractArticleDescription(
  article: { content: string; summary: string; meta?: Record<string, unknown> | null },
  fallback: string,
  maxLength = 160,
): string {
  const metaDesc = typeof article.meta?.description === 'string' ? article.meta.description.trim() : '';
  const candidate = metaDesc || article.summary.trim() || extractSummary(article.content, maxLength) || fallback;
  return truncateMetaDescription(candidate, maxLength);
}

function decodeBasicEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

/**
 * Resolve the social sharing image for an article, preferring frontmatter cover/image
 * (unless explicitly set to `auto`/`generated`), then the first valid <img> in rendered HTML,
 * then the generated dynamic OG image, and finally the site avatar.
 */
export function extractArticleImage(
  rendered: string,
  meta: Record<string, unknown> | null | undefined,
  canonicalURL: URL,
  siteUrl: URL,
  generatedOgImage?: URL,
): ArticleImageInfo {
  const explicitOg = typeof meta?.ogImage === 'string' ? meta.ogImage.trim().toLowerCase() : '';
  if (generatedOgImage && (explicitOg === 'auto' || explicitOg === 'generated')) {
    return {
      url: generatedOgImage,
      isCustom: false,
      isGenerated: true,
      width: OG_IMAGE_WIDTH,
      height: OG_IMAGE_HEIGHT,
      type: OG_IMAGE_TYPE,
    };
  }

  const metaCandidates = [meta?.ogImage, meta?.cover, meta?.image];
  for (const candidate of metaCandidates) {
    if (typeof candidate !== 'string') continue;
    const resolved = httpUrl(candidate.trim(), canonicalURL);
    if (resolved) {
      const metaAlt = typeof meta?.imageAlt === 'string' ? meta.imageAlt.trim() : undefined;
      return { url: resolved, isCustom: true, alt: metaAlt || undefined };
    }
  }

  for (const match of rendered.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    const srcMatch = /\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2];
    if (!rawSrc) continue;
    const resolved = httpUrl(decodeBasicEntities(rawSrc), canonicalURL);
    if (!resolved) continue;

    const altMatch = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const alt = (altMatch?.[1] ?? altMatch?.[2]) ? decodeBasicEntities(altMatch[1] ?? altMatch[2] ?? '').trim() : undefined;
    return { url: resolved, isCustom: true, alt: alt || undefined };
  }

  if (generatedOgImage) {
    return {
      url: generatedOgImage,
      isCustom: false,
      isGenerated: true,
      width: OG_IMAGE_WIDTH,
      height: OG_IMAGE_HEIGHT,
      type: OG_IMAGE_TYPE,
    };
  }

  return {
    url: new URL('/avatar.png', siteUrl),
    isCustom: false,
  };
}

/**
 * Detect document language from text content, falling back to the site default.
 */
export function detectContentLang(text: string, fallback: string): string {
  const sample = text.trim();
  if (!sample) return fallback;

  const kanaCount = sample.match(JAPANESE_KANA_PATTERN)?.length ?? 0;
  if (kanaCount >= 3) return 'ja';

  const hangulCount = sample.match(KOREAN_HANGUL_PATTERN)?.length ?? 0;
  if (hangulCount >= 3) return 'ko';

  const cjkCount = sample.match(CJK_IDEOGRAPH_PATTERN)?.length ?? 0;
  if (cjkCount >= 4) return 'zh-CN';

  return fallback;
}

/**
 * Resolve article language from frontmatter `lang`/`language` or content heuristics.
 */
export function extractArticleLang(
  meta: Record<string, unknown> | null | undefined,
  text: string,
  fallback: string,
): string {
  const explicit = meta?.lang ?? meta?.language;
  if (typeof explicit === 'string') {
    const trimmed = explicit.trim();
    if (LANG_TAG_PATTERN.test(trimmed)) return trimmed;
  }
  return detectContentLang(text, fallback);
}

/**
 * Convert a BCP-47 language tag into an Open Graph `og:locale` value (e.g. `zh_CN`, `en_US`).
 */
export function toOgLocale(lang: string): string {
  const normalized = lang.trim();
  const [primary, region] = normalized.split('-');
  if (primary && region) {
    return `${primary.toLowerCase()}_${region.toUpperCase()}`;
  }
  return DEFAULT_OG_LOCALE_BY_LANG[primary.toLowerCase()] ?? 'en_US';
}

/**
 * Count words in Markdown content, counting CJK ideographs individually and Latin words by token.
 */
export function countArticleWords(content: string): number {
  const plain = stripMarkdownToPlainText(content);
  const cjkCount = plain.match(CJK_IDEOGRAPH_PATTERN)?.length ?? 0;
  const wordCount = plain.match(NON_CJK_WORD_PATTERN)?.length ?? 0;
  return cjkCount + wordCount;
}

/**
 * Safely serialize JSON-LD for embedding inside a `<script type="application/ld+json">` tag.
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function buildPersonNode(siteUrl: URL, author: string): Record<string, unknown> {
  return {
    '@type': 'Person',
    '@id': new URL('/#author', siteUrl).href,
    name: author,
    url: new URL('/', siteUrl).href,
    image: new URL('/avatar.png', siteUrl).href,
  };
}

/**
 * Build Schema.org JSON-LD graph for the homepage / blog index.
 */
export function buildHomeJsonLd(params: {
  siteUrl: URL;
  canonicalUrl: URL;
  siteTitle: string;
  siteDescription: string;
  author: string;
  lang: string;
  articles: Array<{
    title: string;
    slug: string;
    summary: string;
    createdDate: Date;
    updatedDate?: Date;
  }>;
}): Record<string, unknown> {
  const { siteUrl, canonicalUrl, siteTitle, siteDescription, author, lang, articles } = params;
  const homeUrl = new URL('/', siteUrl).href;
  const websiteId = new URL('/#website', siteUrl).href;
  const blogId = new URL('/#blog', siteUrl).href;
  const authorNode = buildPersonNode(siteUrl, author);
  const authorRef = { '@id': authorNode['@id'] };

  return {
    '@context': 'https://schema.org',
    '@graph': [
      authorNode,
      {
        '@type': 'WebSite',
        '@id': websiteId,
        url: homeUrl,
        name: siteTitle,
        description: siteDescription,
        inLanguage: lang,
        publisher: authorRef,
      },
      {
        '@type': 'Blog',
        '@id': blogId,
        url: canonicalUrl.href,
        name: siteTitle,
        description: siteDescription,
        inLanguage: lang,
        author: authorRef,
        publisher: authorRef,
        isPartOf: { '@id': websiteId },
        blogPost: articles.map(post => {
          const postUrl = new URL(articlePath(post.slug), siteUrl).href;
          return {
            '@type': 'BlogPosting',
            headline: post.title,
            url: postUrl,
            mainEntityOfPage: postUrl,
            ...(post.summary ? { description: post.summary } : {}),
            ...(isValidDate(post.createdDate) ? { datePublished: post.createdDate.toISOString() } : {}),
            ...(isValidDate(post.updatedDate) ? { dateModified: post.updatedDate!.toISOString() } : {}),
            author: authorRef,
          };
        }),
      },
    ],
  };
}

/**
 * Build Schema.org JSON-LD graph (`BlogPosting` + `BreadcrumbList`) for an article page.
 */
export function buildArticleJsonLd(params: {
  siteUrl: URL;
  canonicalUrl: URL;
  siteTitle: string;
  author: string;
  lang: string;
  title: string;
  description: string;
  imageUrl: URL;
  createdDate: Date;
  updatedDate?: Date;
  keywords: string[];
  section?: string;
  wordCount: number;
}): Record<string, unknown> {
  const {
    siteUrl, canonicalUrl, siteTitle, author, lang,
    title, description, imageUrl, createdDate, updatedDate,
    keywords, section, wordCount,
  } = params;

  const homeUrl = new URL('/', siteUrl).href;
  const websiteId = new URL('/#website', siteUrl).href;
  const authorNode = buildPersonNode(siteUrl, author);
  const authorRef = { '@id': authorNode['@id'] };

  const posting: Record<string, unknown> = {
    '@type': 'BlogPosting',
    '@id': `${canonicalUrl.href}#article`,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonicalUrl.href,
    },
    url: canonicalUrl.href,
    headline: title,
    description,
    image: imageUrl.href,
    inLanguage: lang,
    author: authorRef,
    publisher: authorRef,
    isPartOf: { '@id': websiteId },
  };

  if (isValidDate(createdDate)) {
    posting.datePublished = createdDate.toISOString();
  }
  if (isValidDate(updatedDate)) {
    posting.dateModified = updatedDate!.toISOString();
  } else if (isValidDate(createdDate)) {
    posting.dateModified = createdDate.toISOString();
  }
  if (keywords.length > 0) {
    posting.keywords = keywords.join(', ');
  }
  if (section) {
    posting.articleSection = section;
  }
  if (wordCount > 0) {
    posting.wordCount = wordCount;
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      authorNode,
      {
        '@type': 'WebSite',
        '@id': websiteId,
        url: homeUrl,
        name: siteTitle,
        publisher: authorRef,
      },
      posting,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: siteTitle,
            item: homeUrl,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: title,
            item: canonicalUrl.href,
          },
        ],
      },
    ],
  };
}

/**
 * Build Schema.org JSON-LD graph (`CollectionPage` + `ItemList` + `BreadcrumbList`) for the links page.
 */
export function buildLinksJsonLd(params: {
  siteUrl: URL;
  canonicalUrl: URL;
  siteTitle: string;
  pageTitle: string;
  description: string;
  lang: string;
  links: Array<{ name: string; url: string; description?: string | null }>;
}): Record<string, unknown> {
  const { siteUrl, canonicalUrl, siteTitle, pageTitle, description, lang, links } = params;
  const homeUrl = new URL('/', siteUrl).href;
  const websiteId = new URL('/#website', siteUrl).href;

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': websiteId,
        url: homeUrl,
        name: siteTitle,
      },
      {
        '@type': 'CollectionPage',
        '@id': canonicalUrl.href,
        url: canonicalUrl.href,
        name: pageTitle,
        description,
        inLanguage: lang,
        isPartOf: { '@id': websiteId },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: links.length,
          itemListElement: links.map((link, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            name: link.name,
            url: link.url,
            ...(link.description ? { description: link.description } : {}),
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: siteTitle,
            item: homeUrl,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: pageTitle,
            item: canonicalUrl.href,
          },
        ],
      },
    ],
  };
}
