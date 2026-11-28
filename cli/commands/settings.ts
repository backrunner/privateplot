import { stringify } from 'yaml';
import { writeFile } from 'node:fs/promises';
import { readSettingsFile, getAuthToken, loadSettings } from '../utils/config';
import { logger } from '../utils/logger';

interface SettingsOptions {
  host?: string;
  token?: string;
}

export async function handleSettings(options: SettingsOptions) {
  try {
    const { path, settings } = await readSettingsFile();
    let updated = false;

    if (options.host) {
      settings.instanceHost = options.host;
      updated = true;
    }

    if (options.token) {
      settings.internalAuthToken = options.token;
      updated = true;
    }

    if (updated) {
      const encoded = path.endsWith('.json') ? JSON.stringify(settings, null, 2) + '\n' : stringify(settings);
      await writeFile(path, encoded, { mode: 0o600 });
      logger.success('Settings updated successfully');
    } else {
      const effective = await loadSettings();
      logger.settingsHeader();
      logger.settings('Instance Host', effective.instanceHost || 'Not set');
      logger.settings('Auth Token', await getAuthToken(effective) ? '********' : 'Not set');
      logger.settingsFooter();
    }
  } catch (error) {
    logger.error(`Error updating settings: ${error}`);
    process.exit(1);
  }
} 