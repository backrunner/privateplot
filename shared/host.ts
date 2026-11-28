/** Accept a URL or the bare hostname stored by earlier publishers. */
export function getBaseUrl(input: string): string {
  const host = input.trim();
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(host);
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(host) ? host : `${local ? 'http' : 'https'}://${host}`);
  if (!/^https?:$/.test(url.protocol) || url.search || url.hash || url.username || url.password) {
    throw new Error('Expected an HTTP(S) instance URL without credentials, a query or a fragment');
  }
  return url.href.replace(/\/+$/, '');
}
