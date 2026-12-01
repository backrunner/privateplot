import init, { Renderer, type FontLoader, type ImageLoader } from '@takumi-rs/wasm';
import takumiWasm from '@takumi-rs/wasm/takumi_wasm_bg.wasm?module';

import { AVATAR_URL as DEFAULT_AVATAR_URL } from '../consts';
import { BEAM_EDGE, BEAM_PEAK, beamFalloff, beamProfile } from '../components/effect/light-model';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  clampVisualText,
  visualTextWidth,
  type ArticleOgPayload,
  type LinksOgPayload,
  type OgPayload,
  type SiteOgPayload,
} from '../utils/og';

interface AssetFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

const FONT_CACHE_NAME = 'og-font-cache';
const FONT_FETCH_TIMEOUT_MS = 2500;
const AVATAR_FETCH_TIMEOUT_MS = 2000;
const MAX_FONT_MEMORY_ENTRIES = 32;
const DEFAULT_FONT_CSS_ORIGIN = 'https://fonts.googleapis.com';
const MODERN_WOFF2_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const JAPANESE_KANA_PATTERN = /[\u3040-\u309F\u30A0-\u30FF]/;
const KOREAN_HANGUL_PATTERN = /[\uAC00-\uD7AF]/;

// Isolate-level caches for stateless compiled WASM renderer, static bundled assets, and immutable font subsets.
let rendererPromise: Promise<Renderer> | undefined;
let baseFontsPromise: Promise<FontLoader[]> | undefined;
let defaultAvatarBytesPromise: Promise<Uint8Array | undefined> | undefined;
const dynamicFontCache = new Map<string, Uint8Array>();

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getAssetsFetcher(env: object): AssetFetcher | undefined {
  const candidate = Reflect.get(env, 'ASSETS');
  if (candidate && typeof candidate === 'object' && 'fetch' in candidate && typeof candidate.fetch === 'function') {
    return candidate as AssetFetcher;
  }
  return undefined;
}

function getFontCssOrigin(env: object): string | undefined {
  const raw = Reflect.get(env, 'OG_FONT_CSS_ORIGIN');
  if (typeof raw !== 'string') return DEFAULT_FONT_CSS_ORIGIN;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'off' || trimmed.toLowerCase() === 'none') {
    return undefined;
  }
  return trimmed.replace(/\/+$/, '');
}

async function fetchStaticAsset(path: string, env: object, siteUrl: URL): Promise<Uint8Array | undefined> {
  const assets = getAssetsFetcher(env);
  if (assets) {
    try {
      const response = await assets.fetch(new Request(`https://assets.local${path}`));
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      console.warn(`Could not read static OG asset ${path} from ASSETS binding`, error);
    }
  }

  try {
    const response = await fetch(new URL(path, siteUrl), { signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS) });
    if (response.ok) return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    console.warn(`Could not fetch static OG asset ${path}`, error);
  }
  return undefined;
}

async function getRenderer(): Promise<Renderer> {
  if (!rendererPromise) {
    rendererPromise = (async () => {
      await init({ module_or_path: takumiWasm });
      return new Renderer({
        cache: { maxBytes: 16 * 1024 * 1024 },
      });
    })().catch((error) => {
      rendererPromise = undefined;
      throw error;
    });
  }
  return rendererPromise;
}

async function loadBaseFonts(env: object, siteUrl: URL): Promise<FontLoader[]> {
  if (!baseFontsPromise) {
    baseFontsPromise = (async () => {
      const specs: Array<{ path: string; weight: 400 | 600 | 700 }> = [
        { path: '/og-assets/inter-400.woff2', weight: 400 },
        { path: '/og-assets/inter-600.woff2', weight: 600 },
        { path: '/og-assets/inter-700.woff2', weight: 700 },
      ];
      const loaded = await Promise.all(
        specs.map(async (spec) => {
          const data = await fetchStaticAsset(spec.path, env, siteUrl);
          return data
            ? ({
                name: 'Inter',
                data,
                weight: spec.weight,
                style: 'normal',
                generic: 'sans-serif',
              } satisfies FontLoader)
            : undefined;
        }),
      );
      const fonts = loaded.filter((font): font is NonNullable<typeof font> => Boolean(font));
      if (!fonts.length) {
        throw new Error('Failed to load base Inter fonts for OG image rendering');
      }
      return fonts;
    })().catch((error) => {
      baseFontsPromise = undefined;
      throw error;
    });
  }
  return baseFontsPromise;
}

function rememberDynamicFont(key: string, data: Uint8Array): void {
  if (dynamicFontCache.size >= MAX_FONT_MEMORY_ENTRIES) {
    const oldestKey = dynamicFontCache.keys().next().value;
    if (oldestKey) dynamicFontCache.delete(oldestKey);
  }
  dynamicFontCache.set(key, data);
}

function pickCjkFamily(text: string): { family: string; name: string } {
  if (JAPANESE_KANA_PATTERN.test(text)) {
    return { family: 'Noto+Sans+JP', name: 'Noto Sans CJK' };
  }
  if (KOREAN_HANGUL_PATTERN.test(text)) {
    return { family: 'Noto+Sans+KR', name: 'Noto Sans CJK' };
  }
  return { family: 'Noto+Sans+SC', name: 'Noto Sans CJK' };
}

async function fetchSubsetFont(
  family: string,
  weight: 400 | 700,
  chars: string,
  cssOrigin: string,
  siteUrl: URL,
): Promise<Uint8Array | undefined> {
  const memKey = `${cssOrigin}|${family}|${weight}|${chars}`;
  const inMemory = dynamicFontCache.get(memKey);
  if (inMemory) return inMemory;

  let cache: Cache | undefined;
  let cacheKeyHref: string | undefined;

  if (typeof caches !== 'undefined') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(memKey));
      const hash = Array.from(new Uint8Array(digest).slice(0, 12), b => b.toString(16).padStart(2, '0')).join('');
      cacheKeyHref = new URL(`/.privateplot-cache/og-font/${hash}`, siteUrl).href;
      cache = await caches.open(FONT_CACHE_NAME);
      const cached = await cache.match(cacheKeyHref);
      if (cached) {
        const bytes = new Uint8Array(await cached.arrayBuffer());
        if (bytes.byteLength > 0) {
          rememberDynamicFont(memKey, bytes);
          return bytes;
        }
      }
    } catch {
      // Cache API is optional; continue to network fetch.
    }
  }

  try {
    const cssUrl = `${cssOrigin}/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(chars)}`;
    const cssRes = await fetch(cssUrl, {
      headers: { 'User-Agent': MODERN_WOFF2_UA },
      signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS),
    });
    if (!cssRes.ok) return undefined;

    const cssText = await cssRes.text();
    const match = /src:\s*url\(([^)]+)\)\s*format\(['"]?(?:woff2|woff|truetype|opentype)['"]?\)/i.exec(cssText);
    const fontUrl = match?.[1]?.replace(/^['"]|['"]$/g, '');
    if (!fontUrl) return undefined;

    const fontRes = await fetch(fontUrl, {
      signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS),
    });
    if (!fontRes.ok) return undefined;

    const bytes = new Uint8Array(await fontRes.arrayBuffer());
    if (bytes.byteLength === 0) return undefined;

    rememberDynamicFont(memKey, bytes);
    if (cache && cacheKeyHref) {
      try {
        await cache.put(
          cacheKeyHref,
          new Response(bytes.slice(0), {
            headers: {
              'Content-Type': 'font/woff2',
              'Cache-Control': 'public, max-age=2592000',
            },
          }),
        );
      } catch {
        // Ignore font cache write errors.
      }
    }
    return bytes;
  } catch {
    return undefined;
  }
}

async function loadDefaultAvatarBytes(env: object, siteUrl: URL): Promise<Uint8Array | undefined> {
  if (!defaultAvatarBytesPromise) {
    defaultAvatarBytesPromise = fetchStaticAsset('/og-assets/avatar.png', env, siteUrl).catch(() => {
      defaultAvatarBytesPromise = undefined;
      return undefined;
    });
  }
  return defaultAvatarBytesPromise;
}

async function loadAvatarBytes(avatarUrl: string, env: object, siteUrl: URL): Promise<Uint8Array | undefined> {
  if (!avatarUrl || avatarUrl === DEFAULT_AVATAR_URL) {
    return loadDefaultAvatarBytes(env, siteUrl);
  }

  try {
    const response = await fetch(avatarUrl, { signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS) });
    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > 0 && bytes.byteLength <= 512 * 1024) {
        return bytes;
      }
    }
  } catch {
    // Fall back to bundled site avatar.
  }
  return loadDefaultAvatarBytes(env, siteUrl);
}

/** Deterministic Mulberry32 PRNG for reproducible Tyndall dust motes per card. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(input: string): number {
  let hVal = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hVal ^= input.charCodeAt(i);
    hVal = Math.imul(hVal, 16777619);
  }
  return hVal >>> 0;
}

/**
 * Compute the exact Spotlight.astro CSS conic-gradient and linear falloff mask
 * sampled directly from `src/components/effect/light-model.ts`.
 */
function buildSpotlightCss(): { beamGradient: string; shaftsGradient: string; falloffMask: string } {
  const angle = 18;
  const spread = 11.5;
  const intensity = 1.48;
  const steps = 28;
  const round = (n: number) => +n.toFixed(4);

  const beamStops = Array.from({ length: steps + 1 }, (_, i) => {
    const u = -BEAM_EDGE + (2 * BEAM_EDGE * i) / steps;
    const alpha = round(BEAM_PEAK * intensity * beamProfile(u));
    // Subtle warm core (#ffecd1) to slightly cooler Tyndall fringe, echoing tyndall.ts
    const coolMix = Math.min(1, Math.abs(u) * 0.42);
    const r = Math.round(255 * (1 - coolMix * 0.10));
    const g = Math.round(236 * (1 - coolMix * 0.03));
    const b = Math.min(255, Math.round(209 * (1 + coolMix * 0.14)));
    return `rgba(${r}, ${g}, ${b}, ${alpha}) ${round(spread * (u + BEAM_EDGE))}deg`;
  });

  // Subtle volumetric ray shafts inside the cone (echoing shafts() in light-model.ts)
  const shaftStops = Array.from({ length: steps + 1 }, (_, i) => {
    const u = -BEAM_EDGE + (2 * BEAM_EDGE * i) / steps;
    const wave = 0.5 + 0.5 * Math.sin(u * 4.7 + 0.9) * Math.cos(u * 2.1 - 0.4);
    const alpha = round(0.11 * beamProfile(u) * wave);
    return `rgba(255, 240, 218, ${alpha}) ${round(spread * (u + BEAM_EDGE))}deg`;
  });

  const falloffStops = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return `rgba(0, 0, 0, ${round(beamFalloff(t * 0.92))}) ${round(t * 100)}%`;
  });

  const startDeg = round(180 - angle - spread * BEAM_EDGE);
  return {
    beamGradient: `conic-gradient(from ${startDeg}deg at -4% -135%, ${beamStops.join(', ')})`,
    shaftsGradient: `conic-gradient(from ${startDeg}deg at -4% -135%, ${shaftStops.join(', ')})`,
    falloffMask: `linear-gradient(${round(180 - angle)}deg, ${falloffStops.join(', ')})`,
  };
}

/**
 * Build deterministic Tyndall dust motes illuminated exclusively inside the volumetric cone.
 */
function buildTyndallMotesMarkup(seedKey: string): string {
  const W = OG_IMAGE_WIDTH;
  const H = OG_IMAGE_HEIGHT;
  const srcX = -0.04 * W;
  const srcY = -1.35 * H;
  const tilt = (18 * Math.PI) / 180;
  const tanSpread = Math.tan((11.5 * Math.PI) / 180);
  const dirX = Math.sin(tilt);
  const dirY = Math.cos(tilt);
  const perpX = -dirY;
  const perpY = dirX;
  const len = Math.abs(W * dirX) + Math.abs(H * dirY);
  const midX = W / 2;
  const midY = H / 2;

  const rand = mulberry32(hashSeed(seedKey));
  const motes: string[] = [];

  for (let i = 0; i < 84; i++) {
    const px = 20 + rand() * (W - 40);
    const py = 18 + rand() * (H - 36);
    const z = rand();
    const shimmer = 0.6 + 0.4 * rand();

    const dx = px - srcX;
    const dy = py - srcY;
    const along = dx * dirX + dy * dirY;
    const across = dx * perpX + dy * perpY;
    const u = across / (Math.max(along, 1) * tanSpread);
    const t = ((px - midX) * dirX + (py - midY) * dirY) / len + 0.5;

    const lit = beamProfile(u) * beamFalloff(Math.max(0, t * 0.92));
    if (lit < 0.08) continue;

    if (z < 0.56) {
      // Crisp far dust glint
      const size = +(2.2 + rand() * 2.2).toFixed(1);
      const opacity = +Math.min(0.78, lit * shimmer * 0.86).toFixed(3);
      motes.push(
        `<div style="position:absolute;left:${px.toFixed(1)}px;top:${py.toFixed(1)}px;width:${size}px;height:${size}px;border-radius:999px;background:rgba(255,247,234,${opacity});"></div>`,
      );
    } else {
      // Soft near out-of-focus bokeh disc
      const size = +(7 + z * z * 9).toFixed(1);
      const opacity = +Math.min(0.28, lit * shimmer * 0.34).toFixed(3);
      motes.push(
        `<div style="position:absolute;left:${px.toFixed(1)}px;top:${py.toFixed(1)}px;width:${size}px;height:${size}px;border-radius:999px;background:radial-gradient(circle, rgba(255,236,209,${opacity}) 0%, rgba(255,236,209,0) 72%);"></div>`,
      );
    }
  }

  return motes.join('');
}

const {
  beamGradient: SPOTLIGHT_BEAM_CSS,
  shaftsGradient: SPOTLIGHT_SHAFTS_CSS,
  falloffMask: SPOTLIGHT_MASK_CSS,
} = buildSpotlightCss();

const BASE_STYLESHEET = `
* {
  box-sizing: border-box;
}
.og-root {
  position: relative;
  width: ${OG_IMAGE_WIDTH}px;
  height: ${OG_IMAGE_HEIGHT}px;
  background-color: #191a1b;
  color: #fafafd;
  font-family: 'Inter', 'Noto Sans CJK', sans-serif;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  padding: 40px 54px 28px 54px;
}
.og-vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 78% 88% at 86% 74%, rgba(8, 9, 10, 0.36) 0%, rgba(8, 9, 10, 0) 70%);
}
.og-beam {
  position: absolute;
  inset: 0;
  background: ${SPOTLIGHT_BEAM_CSS};
  mask-image: ${SPOTLIGHT_MASK_CSS};
  -webkit-mask-image: ${SPOTLIGHT_MASK_CSS};
}
.og-shafts {
  position: absolute;
  inset: 0;
  background: ${SPOTLIGHT_SHAFTS_CSS};
  mask-image: ${SPOTLIGHT_MASK_CSS};
  -webkit-mask-image: ${SPOTLIGHT_MASK_CSS};
}
.og-top-glow {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 56% 52% at 20% -6%, rgba(255, 236, 209, 0.22) 0%, rgba(255, 236, 209, 0.06) 48%, rgba(255, 236, 209, 0) 78%);
}
.og-motes {
  position: absolute;
  inset: 0;
}
.og-content {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
}
.og-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 78px;
  padding: 0 22px 0 16px;
  border-radius: 39px;
  background: linear-gradient(142deg, rgba(42, 42, 44, 0.64) 0%, rgba(44, 45, 47, 0.46) 56%, rgba(48, 50, 50, 0.22) 100%);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: inset 1px 1px 0 rgba(255, 236, 209, 0.12), 2px 4px 16px 0 rgba(0, 0, 0, 0.16);
}
.og-brand {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}
.og-avatar-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 999px;
  overflow: hidden;
  background: #323232;
  border: 1.5px solid rgba(255, 255, 255, 0.16);
  flex-shrink: 0;
}
.og-avatar {
  width: 48px;
  height: 48px;
  object-fit: cover;
  filter: brightness(0.92);
}
.og-avatar-fallback {
  color: #ffecd1;
  font-size: 22px;
  font-weight: 700;
}
.og-site-title {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: #fafafd;
  white-space: nowrap;
}
.og-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  flex: 1;
  width: 100%;
  margin-top: 22px;
  padding: 46px 52px 40px 52px;
  border-radius: 32px;
  background: linear-gradient(142deg, rgba(42, 42, 44, 0.62) 0%, rgba(44, 45, 47, 0.44) 56%, rgba(48, 50, 50, 0.20) 100%);
  backdrop-filter: blur(22px);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: inset 1px 1px 0 rgba(255, 236, 209, 0.13), 2px 8px 26px 0 rgba(0, 0, 0, 0.20);
}
.og-title-row {
  display: flex;
  align-items: stretch;
  gap: 20px;
  width: 100%;
}
.og-accent-bar {
  width: 5px;
  border-radius: 3px;
  margin: 6px 0;
  flex-shrink: 0;
  background: linear-gradient(180deg, rgba(255, 236, 209, 0.68) 0%, rgba(255, 255, 255, 0.30) 100%);
}
.og-title {
  flex: 1;
  margin: 0;
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: -0.02em;
  color: #fafafd;
}
.og-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-left: 25px;
}
.og-pill {
  display: inline-flex;
  align-items: center;
  padding: 7px 17px;
  border-radius: 999px;
  font-size: 17px;
  font-weight: 400;
  line-height: 1.25;
  background: rgba(255, 255, 255, 0.10);
  color: rgba(250, 250, 253, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.og-pill--active {
  font-weight: 600;
  background: rgba(255, 255, 255, 0.17);
  color: #fafafd;
  border-color: rgba(255, 255, 255, 0.15);
}
.og-pill--warm {
  font-weight: 600;
  background: rgba(255, 236, 209, 0.14);
  color: #ffecd1;
  border-color: rgba(255, 236, 209, 0.24);
}
.og-pill--subtle {
  background: rgba(255, 255, 255, 0.06);
  color: rgba(250, 250, 253, 0.72);
  border-color: rgba(255, 255, 255, 0.06);
}
.og-summary {
  margin: 0;
  padding-left: 25px;
  font-size: 23px;
  font-weight: 400;
  line-height: 1.60;
  color: rgba(250, 250, 253, 0.78);
}
.og-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0 14px;
  margin-top: 14px;
}
.og-footer-left {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 15px;
  color: rgba(250, 250, 253, 0.42);
}
.og-footer-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 236, 209, 0.58);
}
.og-footer-right {
  font-size: 15px;
  color: rgba(250, 250, 253, 0.32);
}
`;

function renderPillHtml(label: string, variant: 'default' | 'active' | 'warm' | 'subtle' = 'default'): string {
  const extraClass = variant === 'default' ? '' : ` og-pill--${variant}`;
  return `<span class="og-pill${extraClass}">${escapeHtml(label)}</span>`;
}

function renderHeaderHtml(siteTitle: string, rightPill: { label: string; active?: boolean }, hasAvatar: boolean): string {
  const avatarInner = hasAvatar
    ? '<img class="og-avatar" src="avatar" width="48" height="48" />'
    : `<span class="og-avatar-fallback">${escapeHtml(siteTitle.slice(0, 1).toUpperCase())}</span>`;

  return `
    <header class="og-header">
      <div class="og-brand">
        <div class="og-avatar-wrap">${avatarInner}</div>
        <div class="og-site-title">${escapeHtml(clampVisualText(siteTitle, 38))}</div>
      </div>
      ${renderPillHtml(rightPill.label, rightPill.active ? 'active' : 'default')}
    </header>`;
}

function renderFooterHtml(leftText: string, rightText: string): string {
  return `
    <footer class="og-footer">
      <div class="og-footer-left">
        <span class="og-footer-dot"></span>
        <span>${escapeHtml(leftText)}</span>
      </div>
      <div class="og-footer-right">${escapeHtml(rightText)}</div>
    </footer>`;
}

function buildCardHtml(payload: OgPayload, hasAvatar: boolean): { html: string; seedKey: string } {
  if (payload.kind === 'article') {
    const p: ArticleOgPayload = payload;
    const title = clampVisualText(p.title, 76);
    const titleUnits = visualTextWidth(title);
    const titleSize = titleUnits <= 26 ? 50 : titleUnits <= 46 ? 43 : 37;
    const summary = p.description ? clampVisualText(p.description, 150) : '';

    const metaPills: string[] = [];
    if (p.dateLabel) metaPills.push(renderPillHtml(p.dateLabel, 'default'));
    if (p.section) metaPills.push(renderPillHtml(p.section, 'warm'));
    for (const tag of p.tags.slice(0, 3)) {
      metaPills.push(renderPillHtml(`#${clampVisualText(tag, 18)}`, 'subtle'));
    }

    const body = `
      ${renderHeaderHtml(p.siteTitle, { label: p.host }, hasAvatar)}
      <main class="og-card">
        <div style="display:flex;flex-direction:column;width:100%;">
          <div class="og-title-row">
            <div class="og-accent-bar"></div>
            <h1 class="og-title" style="font-size:${titleSize}px;">${escapeHtml(title)}</h1>
          </div>
          ${summary ? `<p class="og-summary" style="margin-top:22px;">${escapeHtml(summary)}</p>` : ''}
        </div>
        ${metaPills.length ? `<div class="og-pills" style="margin-top:24px;">${metaPills.join('')}</div>` : ''}
      </main>
      ${renderFooterHtml(`${p.host}/article/${clampVisualText(p.slug, 44)}`, p.author)}`;

    return { html: body, seedKey: `article:${p.slug}` };
  }

  if (payload.kind === 'links') {
    const p: LinksOgPayload = payload;
    const title = clampVisualText(p.title, 44);
    const description = p.description ? clampVisualText(p.description, 128) : '';
    const pills: string[] = [];
    if (p.linkCount > 0) {
      pills.push(renderPillHtml(`${p.linkCount} ${p.linkCount === 1 ? 'Friend' : 'Friends'}`, 'warm'));
    }
    pills.push(renderPillHtml(`by ${clampVisualText(p.author, 24)}`, 'subtle'));

    const body = `
      ${renderHeaderHtml(p.siteTitle, { label: 'Links', active: true }, hasAvatar)}
      <main class="og-card">
        <div style="display:flex;flex-direction:column;width:100%;">
          <div class="og-title-row">
            <div class="og-accent-bar"></div>
            <h1 class="og-title" style="font-size:54px;">${escapeHtml(title)}</h1>
          </div>
          ${description ? `<p class="og-summary" style="font-size:25px;margin-top:24px;">${escapeHtml(description)}</p>` : ''}
        </div>
        <div class="og-pills" style="margin-top:24px;">${pills.join('')}</div>
      </main>
      ${renderFooterHtml(`${p.host}/links`, p.author)}`;

    return { html: body, seedKey: `links:${p.title}` };
  }

  const p: SiteOgPayload = payload;
  const title = clampVisualText(p.siteTitle, 44);
  const titleSize = visualTextWidth(title) <= 24 ? 58 : 48;
  const description = p.description ? clampVisualText(p.description, 128) : '';
  const pills: string[] = [
    renderPillHtml(`by ${clampVisualText(p.author, 24)}`, 'warm'),
  ];
  if (p.articleCount && p.articleCount > 0) {
    pills.push(renderPillHtml(`${p.articleCount} ${p.articleCount === 1 ? 'Article' : 'Articles'}`, 'default'));
  }

  const body = `
    ${renderHeaderHtml(p.siteTitle, { label: p.host, active: true }, hasAvatar)}
    <main class="og-card">
      <div style="display:flex;flex-direction:column;width:100%;">
        <div class="og-title-row">
          <div class="og-accent-bar"></div>
          <h1 class="og-title" style="font-size:${titleSize}px;">${escapeHtml(title)}</h1>
        </div>
        ${description ? `<p class="og-summary" style="font-size:26px;margin-top:24px;">${escapeHtml(description)}</p>` : ''}
      </div>
      <div class="og-pills" style="margin-top:24px;">${pills.join('')}</div>
    </main>
    ${renderFooterHtml(`https://${p.host}`, p.author)}`;

  return { html: body, seedKey: `site:${p.host}` };
}

/**
 * Render a 1200x630 PNG OG image matching PrivatePlot's dark frosted-glass + Tyndall spotlight aesthetic.
 */
export async function renderOgImagePng(
  payload: OgPayload,
  env: object,
  siteUrl: URL,
): Promise<Uint8Array> {
  const [renderer, baseFonts, avatarBytes] = await Promise.all([
    getRenderer(),
    loadBaseFonts(env, siteUrl),
    loadAvatarBytes(payload.avatarUrl, env, siteUrl),
  ]);

  const { html: cardInnerHtml, seedKey } = buildCardHtml(payload, Boolean(avatarBytes));
  const fullHtml = `
    <div class="og-root">
      <div class="og-vignette"></div>
      <div class="og-beam"></div>
      <div class="og-shafts"></div>
      <div class="og-top-glow"></div>
      <div class="og-motes">${buildTyndallMotesMarkup(seedKey)}</div>
      <div class="og-content">${cardInnerHtml}</div>
    </div>`;

  const images: ImageLoader[] = avatarBytes ? [{ src: 'avatar', data: avatarBytes }] : [];
  const cssOrigin = getFontCssOrigin(env);

  const pngBytes = await renderer.render(fullHtml, {
    width: OG_IMAGE_WIDTH,
    height: OG_IMAGE_HEIGHT,
    format: 'png',
    dithering: 'ordered-bayer',
    css: [BASE_STYLESHEET],
    fonts: baseFonts,
    images,
    loadFallbackFonts: cssOrigin
      ? async (missingChars: string[]) => {
          const uniqueChars = Array.from(new Set([...missingChars, '…'])).sort().join('').slice(0, 400);
          if (!uniqueChars) return undefined;
          const { family, name } = pickCjkFamily(uniqueChars);
          const [regular, bold] = await Promise.all([
            fetchSubsetFont(family, 400, uniqueChars, cssOrigin, siteUrl),
            fetchSubsetFont(family, 700, uniqueChars, cssOrigin, siteUrl),
          ]);
          const loaded: FontLoader[] = [];
          if (regular) {
            loaded.push({ name, data: regular, weight: 400, style: 'normal', optional: true, cache: 'none' });
          }
          if (bold) {
            loaded.push({ name, data: bold, weight: 600, style: 'normal', optional: true, cache: 'none' });
            loaded.push({ name, data: bold, weight: 700, style: 'normal', optional: true, cache: 'none' });
          } else if (regular) {
            loaded.push({ name, data: regular, weight: 600, style: 'normal', optional: true, cache: 'none' });
            loaded.push({ name, data: regular, weight: 700, style: 'normal', optional: true, cache: 'none' });
          }
          return loaded.length ? loaded : undefined;
        }
      : undefined,
  });

  return pngBytes;
}
