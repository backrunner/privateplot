/** Split a leading YAML block without changing Markdown whitespace or line endings. */
export function splitFrontmatter(source: string) {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = source.slice(bom.length);
  const opening = /^---[ \t]*\r?\n/.exec(text);
  const delimiter = /^---[ \t]*(?:\r?\n|$)/gm;
  delimiter.lastIndex = opening?.[0].length ?? 0;
  const closing = opening && delimiter.exec(text);
  return {
    bom,
    newline: text.match(/\r?\n/)?.[0] ?? '\n',
    yaml: closing ? text.slice(opening[0].length, closing.index) : undefined,
    body: closing ? text.slice(delimiter.lastIndex) : text,
  };
}
