import { splitFrontmatter } from './frontmatter';
import { getBaseUrl } from './host';

// The CLI and Obsidian bundle their own YAML dependency.
interface YamlDocument {
  errors: readonly Error[];
  contents: unknown;
  toJS(): unknown;
  set(key: string, value: string): void;
  delete(key: string): boolean;
  toString(): string;
}

interface YamlCodec {
  parseDocument(text: string): YamlDocument;
  stringify(value: unknown): string;
}

export interface Publication {
  id: string;
  host: string;
  publishedAt: string;
  hash?: string;
}

/** Only the article endpoint's own 404 confirms that a saved ID is gone. */
export function isMissingArticle(status?: number, body?: string): boolean {
  if (status !== 404 || !body) return false;
  try {
    return JSON.parse(body)?.error === 'Article not found';
  } catch {
    return false;
  }
}

export function readNote(source: string, codec: YamlCodec) {
  const { bom, newline, yaml, body } = splitFrontmatter(source);
  const document = codec.parseDocument(yaml ?? '');
  if (document.errors.length) throw document.errors[0];
  const data = document.contents === null ? {} : document.toJS();
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a YAML mapping in frontmatter');
  const fields = data as Record<string, unknown>;
  const stringField = (key: string) => {
    const value = fields[key];
    if (value == null) return undefined;
    if (typeof value !== 'string') throw new Error(`Expected a string for ${key}`);
    return value;
  };
  const id = stringField('privateplot-id');
  const host = stringField('privateplot-host');

  return {
    id,
    host,
    hash: stringField('privateplot-content-hash'),
    draft: fields.draft === true,
    title: stringField('title'),
    publishedId(instance: string) {
      return host && getBaseUrl(host) === getBaseUrl(instance) ? id : undefined;
    },
    article(basename: string) {
      const metadata = Object.fromEntries(Object.entries(fields).filter(([key]) => !key.startsWith('privateplot-')));
      const content = Object.keys(metadata).length ? `---\n${codec.stringify(metadata)}---\n${body}` : body;
      const title = stringField('title') || basename.replace(/[-_]/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
      return { title, content, summary: stringField('summary'), slug: stringField('slug') };
    },
    withPublication(publication: Publication | null): string {
      const changes = {
        'privateplot-id': publication?.id,
        'privateplot-host': publication?.host,
        'privateplot-last-published': publication?.publishedAt,
        'privateplot-content-hash': publication?.hash,
      };
      for (const [key, value] of Object.entries(changes)) {
        if (value !== undefined) document.set(key, value);
        else if (Object.prototype.hasOwnProperty.call(fields, key)) document.delete(key);
      }
      const updated = document.toString().replace(/\r?\n/g, newline);
      if (!publication && updated.trim() === '{}') return bom + body;
      return `${bom}---${newline}${updated}---${newline}${body}`;
    },
  };
}
