import * as yaml from 'yaml';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Settings } from '../types';
import { getAuthToken } from '../utils/config';
import { logger } from '../utils/logger';
import { editMarkdownFile, isMarkdownFile } from '../utils/files';
import { apiRequest } from '../utils/api';
import { isMissingArticle, readNote } from '../../shared/publishing';

async function askForConfirmation(title: string, path: string, id: string): Promise<boolean> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout
  });

  logger.deleteConfirm();
  logger.articleInfo('Title', title);
  logger.articleInfo('Path', path);
  logger.articleInfo('ID', id);
  logger.deletePrompt();

  return new Promise(resolve => {
    rl.once('close', () => resolve(false));
    rl.question('', answer => {
      resolve(answer.toLowerCase() === 'y');
      rl.close();
    });
  });
}

export async function deleteArticle(filePath: string, settings: Settings) {
  const isMd = await isMarkdownFile(filePath);
  if (!isMd) {
    logger.error(`Invalid file: ${filePath} - must be a markdown file`);
    process.exit(1);
  }

  const content = await readFile(filePath, 'utf-8');
  const note = readNote(content, yaml);
  if (!note.id) throw new Error('No article ID found in frontmatter');
  if (!settings.instanceHost || !note.publishedId(settings.instanceHost)) {
    throw new Error('Article belongs to a different host. Use its configured instance to delete it.');
  }
  if (!await getAuthToken(settings)) throw new Error('Set the internal auth token before deleting');

  const confirmed = await askForConfirmation(
    note.title || 'Untitled',
    filePath,
    note.id
  );

  if (!confirmed) {
    logger.info('Delete operation cancelled');
    return;
  }

  logger.articleAction('Deleting', note.title || 'Untitled');
  const result = await apiRequest(settings, {
    method: 'DELETE',
    path: '/api/internal/article',
    queryParams: { id: note.id },
  });
  if (result.status !== 204 && !isMissingArticle(result.status, result.error)) {
    throw new Error(result.error || 'Unexpected response to delete request');
  }

  await editMarkdownFile(filePath, source => {
    const latest = readNote(source, yaml);
    return latest.id === note.id && latest.host === note.host ? latest.withPublication(null) : source;
  });
  if (result.status === 404) logger.warning('Article was already absent on the server');
  else logger.success('Article deleted successfully');
}
