import { INDEXNOW_ENDPOINT as DEFAULT_INDEXNOW_ENDPOINT, getSiteConfig } from '../consts';
import { getSiteUrl } from '../utils/seo';
import { httpUrl } from '../utils/url';

const INDEXNOW_KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/;
const MAX_URLS_PER_BATCH = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;

export interface IndexNowSubmitResult {
  enabled: boolean;
  ok: boolean;
  status?: number;
  submitted: string[];
  error?: string;
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export class IndexNowService {
  private readonly siteUrl: URL;
  private readonly enabled: boolean;
  private readonly key: string;
  private readonly endpoint: URL;
  private readonly keyLocation: URL;

  public constructor(env: object, astroSite?: URL) {
    const config = getSiteConfig(env);
    this.siteUrl = getSiteUrl(env, astroSite);

    const trimmedKey = config.INDEXNOW_KEY.trim();
    if (trimmedKey && !INDEXNOW_KEY_PATTERN.test(trimmedKey)) {
      console.warn('Invalid INDEXNOW_KEY format; IndexNow is disabled (expected 8-128 alphanumeric/hyphen chars).');
    }

    this.enabled = INDEXNOW_KEY_PATTERN.test(trimmedKey);
    this.key = this.enabled ? trimmedKey : '';
    this.endpoint = httpUrl(config.INDEXNOW_ENDPOINT.trim()) ?? new URL(DEFAULT_INDEXNOW_ENDPOINT);
    this.keyLocation = this.enabled
      ? (httpUrl(config.INDEXNOW_KEY_LOCATION.trim(), this.siteUrl) ?? new URL(`/${this.key}.txt`, this.siteUrl))
      : this.siteUrl;
  }

  /** Whether IndexNow is configured with a valid key. */
  public isEnabled(): boolean {
    return this.enabled;
  }

  /** Return the configured key when enabled, or an empty string otherwise. */
  public getKey(): string {
    return this.key;
  }

  /** Check whether a requested key-file segment matches the active IndexNow key. */
  public matchesKey(candidate?: string): boolean {
    return this.enabled && candidate === this.key;
  }

  /**
   * Resolve and filter candidate paths/URLs to unique, canonical same-host URLs
   * as required by the IndexNow specification.
   */
  public resolveUrls(inputs: readonly (string | URL)[]): string[] {
    const seen = new Set<string>();
    const resolved: string[] = [];
    for (const input of inputs) {
      const url = input instanceof URL
        ? (input.protocol === 'https:' || input.protocol === 'http:' ? input : undefined)
        : httpUrl(input.trim(), this.siteUrl);
      if (!url || url.host !== this.siteUrl.host) continue;
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      resolved.push(url.href);
    }
    return resolved;
  }

  /**
   * Submit one or more URLs to the configured IndexNow endpoint.
   */
  public async submit(inputs: readonly (string | URL)[]): Promise<IndexNowSubmitResult> {
    if (!this.enabled) {
      return { enabled: false, ok: false, submitted: [] };
    }

    const urlList = this.resolveUrls(inputs);
    if (!urlList.length) {
      return { enabled: true, ok: true, submitted: [] };
    }

    let lastStatus: number | undefined;
    const submitted: string[] = [];

    for (let offset = 0; offset < urlList.length; offset += MAX_URLS_PER_BATCH) {
      const batch = urlList.slice(offset, offset + MAX_URLS_PER_BATCH);
      try {
        const response = await fetch(this.endpoint.href, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            host: this.siteUrl.host,
            key: this.key,
            keyLocation: this.keyLocation.href,
            urlList: batch,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        lastStatus = response.status;
        if (response.status !== 200 && response.status !== 202) {
          const text = await response.text().catch(() => '');
          return {
            enabled: true,
            ok: false,
            status: response.status,
            submitted,
            error: text.trim() || `IndexNow returned HTTP ${response.status}`,
          };
        }
        submitted.push(...batch);
      } catch (error) {
        return {
          enabled: true,
          ok: false,
          status: lastStatus,
          submitted,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return {
      enabled: true,
      ok: true,
      status: lastStatus,
      submitted,
    };
  }

  /**
   * Fire-and-forget submission bound to the Worker's ExecutionContext via `waitUntil`.
   * No-op when IndexNow is disabled.
   */
  public notify(inputs: readonly (string | URL)[], ctx?: WaitUntilContext): void {
    if (!this.enabled) return;

    const task = this.submit(inputs).then(result => {
      if (!result.ok) {
        console.warn('IndexNow notification failed:', result.status ?? 'network', result.error ?? '');
      }
    });

    if (ctx) {
      ctx.waitUntil(task);
    } else {
      void task;
    }
  }
}
