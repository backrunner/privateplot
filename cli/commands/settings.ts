import inquirer from 'inquirer';
import { stringify } from 'yaml';
import { chmod, writeFile } from 'node:fs/promises';
import { getBaseUrl } from '../../shared/host';
import { readSettingsFile, getAuthToken, loadSettings } from '../utils/config';
import { logger } from '../utils/logger';

interface SettingsOptions {
  host?: string;
  token?: string | boolean;
  tokenStdin?: boolean;
}

async function readTokenFromStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function resolveTokenInput(options: SettingsOptions): Promise<string | undefined> {
  if (options.tokenStdin && typeof options.token === 'string') {
    throw new Error('Specify either --token <value> or --token-stdin, not both');
  }
  if (options.tokenStdin || (options.token === true && !process.stdin.isTTY)) {
    const token = await readTokenFromStdin();
    if (!token) throw new Error('No auth token provided on stdin');
    return token;
  }
  if (options.token === true) {
    const { token } = await inquirer.prompt<{ token: string }>([
      {
        type: 'password',
        name: 'token',
        message: 'Enter internal auth token:',
        mask: '*',
        validate: (input: string) => input.trim().length > 0 || 'Token cannot be empty',
      },
    ]);
    return token.trim();
  }
  if (typeof options.token === 'string') {
    logger.warning('Passing --token as a command argument may expose it in shell history; prefer --token (interactive) or --token-stdin.');
    const token = options.token.trim();
    if (!token) throw new Error('Token cannot be empty');
    return token;
  }
  return undefined;
}

export async function handleSettings(options: SettingsOptions) {
  try {
    const { path, settings } = await readSettingsFile();
    let updated = false;

    if (options.host) {
      settings.instanceHost = getBaseUrl(options.host);
      updated = true;
    }

    const token = await resolveTokenInput(options);
    if (token !== undefined) {
      settings.internalAuthToken = token;
      updated = true;
    }

    if (updated) {
      const encoded = path.endsWith('.json') ? JSON.stringify(settings, null, 2) + '\n' : stringify(settings);
      await writeFile(path, encoded, { mode: 0o600 });
      await chmod(path, 0o600);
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