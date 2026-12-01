import { isValidDate } from './date';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_TYPE = 'image/png';

/**
 * Bump this version whenever the OG visual template changes so all
 * versioned URLs (`?v=...`) and edge cache entries invalidate cleanly.
 */
export const OG_TEMPLATE_VERSION = 'v1';

export type OgKind = 'site' | 'links' | 'article';

export interface SiteOgPayload {
  kind: 'site';
  templateVersion: string;
  cacheVersion: string;
  siteTitle: string;
  description: string;
  author: string;
  host: string;
  avatarUrl: string;
  articleCount?: number;
}

export interface LinksOgPayload {
  kind: 'links';
  templateVersion: string;
  cacheVersion: string;
  siteTitle: string;
  title: string;
  description: string;
  author: string;
  host: string;
  avatarUrl: string;
  linkCount: number;
}

export interface ArticleOgPayload {
  kind: 'article';
  templateVersion: string;
  cacheVersion: string;
  slug: string;
  siteTitle: string;
  title: string;
  description: string;
  author: string;
  host: string;
  avatarUrl: string;
  dateLabel?: string;
  section?: string;
  tags: string[];
}

export type OgPayload = SiteOgPayload | LinksOgPayload | ArticleOgPayload;

const OG_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function siteOgPath(): string {
  return '/og/site.png';
}

export function linksOgPath(): string {
  return '/og/links.png';
}

export function articleOgPath(slug: string): string {
  return `/og/article/${slug.split('/').map(encodeURIComponent).join('/')}.png`;
}

export function getOgCacheVersion(env: object): string {
  const raw = Reflect.get(env, 'OG_CACHE_VERSION');
  return typeof raw === 'string' ? raw.trim() : '';
}

export function formatOgDate(date?: Date | null): string | undefined {
  if (!date || !isValidDate(date)) return undefined;
  return OG_DATE_FORMATTER.format(date);
}

export function buildSiteOgPayload(params: {
  siteTitle: string;
  description: string;
  author: string;
  siteUrl: URL;
  avatarUrl: string;
  cacheVersion?: string;
  articleCount?: number;
}): SiteOgPayload {
  return {
    kind: 'site',
    templateVersion: OG_TEMPLATE_VERSION,
    cacheVersion: params.cacheVersion ?? '',
    siteTitle: params.siteTitle.trim(),
    description: params.description.trim(),
    author: params.author.trim(),
    host: params.siteUrl.host,
    avatarUrl: params.avatarUrl.trim(),
    ...(typeof params.articleCount === 'number' && params.articleCount > 0
      ? { articleCount: params.articleCount }
      : {}),
  };
}

export function buildLinksOgPayload(params: {
  siteTitle: string;
  title: string;
  description: string;
  author: string;
  siteUrl: URL;
  avatarUrl: string;
  linkCount: number;
  cacheVersion?: string;
}): LinksOgPayload {
  return {
    kind: 'links',
    templateVersion: OG_TEMPLATE_VERSION,
    cacheVersion: params.cacheVersion ?? '',
    siteTitle: params.siteTitle.trim(),
    title: params.title.trim(),
    description: params.description.trim(),
    author: params.author.trim(),
    host: params.siteUrl.host,
    avatarUrl: params.avatarUrl.trim(),
    linkCount: Math.max(0, Math.floor(params.linkCount)),
  };
}

export function buildArticleOgPayload(params: {
  slug: string;
  siteTitle: string;
  title: string;
  description: string;
  author: string;
  siteUrl: URL;
  avatarUrl: string;
  createdDate?: Date | null;
  section?: string;
  tags?: string[];
  cacheVersion?: string;
}): ArticleOgPayload {
  return {
    kind: 'article',
    templateVersion: OG_TEMPLATE_VERSION,
    cacheVersion: params.cacheVersion ?? '',
    slug: params.slug,
    siteTitle: params.siteTitle.trim(),
    title: params.title.trim(),
    description: params.description.trim(),
    author: params.author.trim(),
    host: params.siteUrl.host,
    avatarUrl: params.avatarUrl.trim(),
    dateLabel: formatOgDate(params.createdDate),
    section: params.section?.trim() || undefined,
    tags: (params.tags ?? []).map(tag => tag.trim()).filter(Boolean).slice(0, 3),
  };
}

/**
 * Compute a compact, deterministic 16-hex-char fingerprint for an OG payload.
 */
export async function computeOgFingerprint(payload: OgPayload): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
}

export function buildVersionedOgUrl(pathname: string, siteUrl: URL, fingerprint: string): URL {
  const url = new URL(pathname, siteUrl);
  url.searchParams.set('v', fingerprint);
  return url;
}

/**
 * Compute approximate visual width where CJK / fullwidth glyphs count ~1.85x Latin glyphs.
 */
export function visualTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    ) {
      width += 1.85;
    } else if (code > 0xffff) {
      width += 2.0;
    } else {
      width += 1;
    }
  }
  return width;
}

/**
 * Cleanly clamp text to an approximate visual width for OG cards without awkward mid-word cuts.
 */
export function clampVisualText(text: string, maxUnits: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (visualTextWidth(normalized) <= maxUnits) return normalized;

  let acc = 0;
  let cutIndex = 0;
  const chars = Array.from(normalized);
  for (let i = 0; i < chars.length; i++) {
    const w = visualTextWidth(chars[i]);
    if (acc + w > maxUnits - 1.5) break;
    acc += w;
    cutIndex = i + 1;
  }

  let slice = chars.slice(0, cutIndex).join('').trimEnd();
  // Avoid breaking in the middle of an ASCII word when a clean separator is nearby
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace > Math.floor(slice.length * 0.65) && /[A-Za-z0-9]$/.test(slice)) {
    slice = slice.slice(0, lastSpace).trimEnd();
  }
  return `${slice.replace(/[，、；：,:;\-–—]+$/, '')}…`;
}
