// @ts-check
import { defineConfig } from 'astro/config';
import dotenv from 'dotenv';
import cloudflare from '@astrojs/cloudflare';
import { AstroPWAIntegration } from '@vite-pwa/astro';

// Load environment variables
dotenv.config({ quiet: true });

import { SITE_URL } from './src/consts.ts';

// https://astro.build/config
export default defineConfig({
  session: false,
  output: 'server',
  site: process.env.SITE_URL || SITE_URL,
  integrations: [
    AstroPWAIntegration({
      base: '/',
      scope: '/',
      includeManifestIcons: false,
      injectRegister: false,
      registerType: 'autoUpdate',
      manifest: {
        id: '/',
        name: 'BackRunner\'s Plot',
        short_name: 'BackRunner\'s Plot',
        theme_color: '#191a1b',
      },
      pwaAssets: {
        config: true,
      },
      generateSW: {
        navigateFallback: null,
        globPatterns: ['favicon.ico', 'avatar-*.webp'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin, request }) =>
              sameOrigin && request.mode === 'navigate' &&
              (url.pathname === '/' || /^\/links\/?$/.test(url.pathname) || url.pathname.startsWith('/article/')),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'offline-ssr-pages-cache',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 100, maxAgeSeconds: 7 * 86400 },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/_astro/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'hashed-assets',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 100, maxAgeSeconds: 30 * 86400 },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/katex/'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'katex-assets',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 48, maxAgeSeconds: 30 * 86400 },
            },
          },
        ],
      },
    }),
  ],
  adapter: cloudflare({ imageService: 'compile' }),
  build: { inlineStylesheets: "always" },
  vite: {
    ...(process.env.ALLOWED_HOSTS
      ? {
          server: {
            allowedHosts: process.env.ALLOWED_HOSTS.split(','),
          },
        }
      : undefined),
  },
});
