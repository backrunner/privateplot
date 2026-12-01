import MarkdownIt from 'markdown-it';
import { fromHighlighter } from '@shikijs/markdown-it/core';
import { createHighlighterCore } from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';
import { full as emoji } from 'markdown-it-emoji';
import { katex } from '@mdit/plugin-katex';
import githubAlerts from 'markdown-it-github-alerts';
import taskLists from 'markdown-it-task-lists';
import slugify from 'slugify';

// Strip everything except letters, numbers and spaces; unlike `strict`, this keeps CJK headings
const HEADING_ID_REMOVE = /[^\p{L}\p{N}\s]/gu;

let renderer: Promise<ReturnType<typeof MarkdownIt>> | undefined;

export function getMarkdownRenderer(): Promise<ReturnType<typeof MarkdownIt>> {
  renderer ??= createRenderer().catch(error => {
    renderer = undefined;
    throw error;
  });
  return renderer;
}

async function createRenderer(): Promise<ReturnType<typeof MarkdownIt>> {
  const md = MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    breaks: true
  })
    .use(emoji)
    .use(katex)
    .use(githubAlerts)
    .use(taskLists, { label: true });

  // Unicode-aware heading ids, de-duplicated per document
  md.core.ruler.push('heading_ids', ({ tokens }) => {
    const usedIds = new Map<string, number>();
    tokens.forEach((token, idx) => {
      if (token.type !== 'heading_open') return;
      const baseId = slugify(tokens[idx + 1].content, { lower: true, remove: HEADING_ID_REMOVE }) || 'section';
      let id = baseId;
      let suffix = usedIds.get(baseId) ?? 1;
      while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
      usedIds.set(baseId, suffix);
      usedIds.set(id, 1);
      token.attrSet('id', id);
      token.attrJoin('class', 'heading-with-anchor');
    });
  });

  md.renderer.rules.heading_close = (tokens, idx, options, _env, self) => {
    const headingId = md.utils.escapeHtml(String(tokens[idx - 2].attrGet('id')));
    return `<a href="#${headingId}" class="heading-anchor" aria-label="Link to this section"></a>`
      + self.renderToken(tokens, idx, options);
  };

  // Defer offscreen images in article bodies while keeping the first image eager for LCP
  const defaultImageRule = md.renderer.rules.image;
  const imageCounts = new WeakMap<object, number>();
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const seen = env && typeof env === 'object' ? (imageCounts.get(env) ?? 0) : 0;
    if (env && typeof env === 'object') imageCounts.set(env, seen + 1);
    if (!token.attrGet('decoding')) token.attrSet('decoding', 'async');
    if (seen > 0 && !token.attrGet('loading')) token.attrSet('loading', 'lazy');
    return defaultImageRule
      ? defaultImageRule(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
  };

  const highlighter = await createHighlighterCore({
    themes: [
       import('@shikijs/themes/github-dark'),
    ],
    langs: [
       import('@shikijs/langs/typescript'),
       import('@shikijs/langs/json'),
       import('@shikijs/langs/yaml'),
       import('@shikijs/langs/javascript'),
       import('@shikijs/langs/astro'),
       import('@shikijs/langs/tsx'),
       import('@shikijs/langs/jsx'),
       import('@shikijs/langs/vue'),
       import('@shikijs/langs/python'),
       import('@shikijs/langs/css'),
       import('@shikijs/langs/html'),
       import('@shikijs/langs/xml'),
       import('@shikijs/langs/go'),
       import('@shikijs/langs/rust'),
       import('@shikijs/langs/ruby'),
       import('@shikijs/langs/swift'),
       import('@shikijs/langs/ini'),
       import('@shikijs/langs/toml'),
       import('@shikijs/langs/bash'),
       import('@shikijs/langs/powershell'),
       import('@shikijs/langs/nginx'),
       import('@shikijs/langs/docker'),
    ],
    // @ts-ignore
    engine: createOnigurumaEngine(() => import('shiki/onig.wasm')),
  });

  md.use(fromHighlighter(highlighter, {
    theme: 'github-dark',
    // @ts-expect-error The adapter's type omits Shiki's built-in plain text language.
    fallbackLanguage: 'text',
  }));

  return md;
}
