import dotenv from 'dotenv';
import { parse } from 'yaml';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Settings } from '../types';
import { logger } from './logger';

dotenv.config({ quiet: true });

const CONFIG_PATHS = [
  join(process.cwd(), '.privateplot'),      // YAML or JSON
  join(process.cwd(), '.privateplot.json'), // JSON
  join(process.cwd(), '.privateplot.yaml'), // YAML
  join(process.cwd(), '.privateplot.yml'),  // YAML
] as const;

const DEFAULT_HOST = 'http://localhost:4321';

export async function readSettingsFile(): Promise<{ path: string; settings: Settings }> {
  const path = CONFIG_PATHS.find(candidate => existsSync(candidate));
  if (!path) return { path: CONFIG_PATHS[0], settings: {} };
  const content = await readFile(path, 'utf8');
  const settings = !content.trim() ? {} : path.endsWith('.json') ? JSON.parse(content) : parse(content);
  if (settings == null || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error(`Invalid settings in ${path}: expected a mapping`);
  }
  for (const key of ['instanceHost', 'internalAuthToken']) {
    if (settings[key] !== undefined && typeof settings[key] !== 'string') {
      throw new Error(`Invalid ${key} in ${path}: expected a string`);
    }
  }
  return { path, settings };
}

export async function loadSettings(): Promise<Settings> {
  const { settings } = await readSettingsFile();
  const instanceHost = process.env.PRIVATEPLOT_HOST || settings.instanceHost;
  if (!instanceHost) logger.warning('No instance host configured, using default: ' + DEFAULT_HOST);
  return { ...settings, instanceHost: instanceHost || DEFAULT_HOST };
}

export async function getAuthToken(settings: Settings): Promise<string> {
  return process.env.INTERNAL_AUTH_TOKEN || settings.internalAuthToken || '';
}
