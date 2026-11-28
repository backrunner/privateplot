export const ARTICLE_PAGE_SIZE = 10;

export interface ArticleCursor {
  createdDate: Date;
  id: string;
}

export function nextArticlePage(page: number, last: ArticleCursor): string {
  const params = new URLSearchParams({ page: String(page + 1), before: `${last.createdDate.getTime()}:${last.id}` });
  return `/?${params}`;
}

export function readArticleCursor(url: URL): ArticleCursor | undefined {
  const match = /^(-?\d+):(.+)$/s.exec(url.searchParams.get('before') ?? '');
  if (!match) return undefined;
  const createdDate = new Date(Number(match[1]));
  return Number.isFinite(createdDate.getTime()) ? { createdDate, id: match[2] } : undefined;
}

export function articlePath(slug: string): string {
  return `/article/${slug.split('/').map(encodeURIComponent).join('/')}`;
}

export function readArticlePage(url: URL): number {
  const page = Number(url.searchParams.get("page"));
  return Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(page * ARTICLE_PAGE_SIZE)
    ? page
    : 1;
}
