import * as yaml from 'yaml';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Settings, ArticleResponse, PublishStats, FailedArticle, PublishOptions } from '../types';
import { logger } from '../utils/logger';
import { editMarkdownFile, isMarkdownFile, isDirectory, findMarkdownFiles } from '../utils/files';
import { apiRequest } from '../utils/api';
import { getAuthToken } from '../utils/config';
import { getBaseUrl } from '../../shared/host';
import { isMissingArticle, readNote } from '../../shared/publishing';

const MAX_ATTEMPTS = 3;

type PublishResult = { status: 'published' | 'skipped' } | {
  status: 'failed';
  article: FailedArticle;
  canRetry: boolean;
};

async function publishSingleArticle(path: string, settings: Settings, host: string): Promise<PublishResult> {
  let title = basename(path, extname(path));
  let attempts = 0;
  let savedId: string | undefined;
  const failed = (error: string, canRetry: boolean): PublishResult => ({
    status: 'failed', canRetry, article: { path, title, error, attempts },
  });

  try {
    const note = readNote(await readFile(path, 'utf8'), yaml);
    const article = note.article(title);
    title = article.title;
    const id = note.publishedId(host);
    const hash = createHash('sha256').update(JSON.stringify(article)).digest('hex');
    if (note.draft || (id && note.hash === hash)) {
      logger.skipped(title, note.draft ? 'draft' : 'no changes since last publish');
      return { status: 'skipped' };
    }

    let updateId = id;
    for (;;) {
      attempts++;
      logger.articleAction(updateId ? 'Updating' : 'Publishing', title);
      const result = await apiRequest<ArticleResponse>(settings, {
        method: updateId ? 'PATCH' : 'PUT',
        path: '/api/internal/article',
        queryParams: updateId ? { id: updateId } : undefined,
        body: article,
      });
      if (result.success) {
        if (typeof result.data?.id !== 'string' || !result.data.id) {
          return failed('The server did not return an article ID. Check the instance before retrying.', false);
        }
        savedId = result.data.id;
        break;
      }
      if (updateId && isMissingArticle(result.status, result.error)) {
        // Notes deleted with older clients still carry the old ID.
        updateId = undefined;
        continue;
      }
      const transient = !result.status || result.status === 429 || result.status >= 500;
      if (!updateId || !transient || attempts >= MAX_ATTEMPTS) {
        return failed(result.error || 'Request failed', result.status !== 401 && result.status !== 403);
      }
      logger.retry(title, attempts + 1);
      await delay(1000);
    }

    // An editor may have changed the note while the request was in flight.
    const publication = { id: savedId, host, publishedAt: new Date().toISOString(), hash };
    await editMarkdownFile(path, source => {
      const latest = readNote(source, yaml);
      if (latest.id !== note.id || latest.host !== note.host) throw new Error('The publication metadata changed');
      return latest.withPublication(publication);
    });
    return { status: 'published' };
  } catch (error) {
    return savedId
      ? failed(`Article ${savedId} was published, but its local metadata could not be saved: ${error}`, false)
      : failed(String(error), true);
  }
}

async function askForConfirmation(files: string[], basePath: string): Promise<boolean> {
  if (files.length === 0) {
    return false;
  }

  const previewLimit = 5;
  const preview = files.slice(0, previewLimit);
  const normalizedBasePath = basePath.replace(/\\/g, '/');

  logger.info('Found publishable markdown files:');
  preview.forEach(file => {
    const normalizedFile = file.replace(/\\/g, '/');
    const relativePath = normalizedFile !== normalizedBasePath && normalizedFile.startsWith(normalizedBasePath)
      ? normalizedFile.slice(normalizedBasePath.length).replace(/^\/+/, '')
      : normalizedFile;
    logger.info(`- ${relativePath}`);
  });

  if (files.length > previewLimit) {
    logger.info(`... and ${files.length - previewLimit} more files`);
  }
  logger.info(`Total: ${files.length} files`);

  const { default: inquirer } = await import('inquirer');
  const { confirm } = await inquirer.prompt([{
    type: 'confirm',
    name: 'confirm',
    message: `Do you want to publish these ${files.length} files?`,
    default: false
  }]);

  return confirm ? true : false;
}

async function publishBatch(files: string[], concurrency: number, settings: Settings, host: string) {
  const stats: PublishStats = { total: files.length, published: 0, skipped: 0, failed: 0 };
  const failures: FailedArticle[] = [];
  const retry: string[] = [];
  const pending = files.values();
  const worker = async () => {
    for (const file of pending) {
      const result = await publishSingleArticle(file, settings, host);
      stats[result.status]++;
      if (result.status === 'failed') {
        failures.push(result.article);
        if (result.canRetry) retry.push(file);
      }
      logger.progress(stats.published + stats.skipped + stats.failed, stats.total);
    }
  };
  logger.publishStart(files.length);
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  logger.publishEnd(stats);
  logger.failedArticles(failures);
  return { failed: failures.length, retry };
}

export async function publishArticle(path: string, settings: Settings, options: PublishOptions = {}) {
  const concurrency = options.concurrency ?? 10;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('Concurrency must be a positive integer');
  const isDir = await isDirectory(path);
  if (!isDir && !await isMarkdownFile(path)) throw new Error(`Expected a Markdown file or directory at ${path}`);
  const files = isDir ? await findMarkdownFiles(path) : [path];
  const publishable: string[] = [];
  let invalid = 0;
  for (const file of files) {
    try {
      const note = readNote(await readFile(file, 'utf8'), yaml);
      if (note.draft) logger.skipped(file, 'draft');
      else publishable.push(file);
    } catch (error) {
      logger.error(`${file}: ${error}`);
      invalid++;
    }
  }
  if (invalid) process.exitCode = 1;
  if (!publishable.length) {
    logger.info('No publishable Markdown files found');
    return;
  }
  if (!settings.instanceHost || !await getAuthToken(settings)) throw new Error('Set the instance host and auth token before publishing');
  if (!await askForConfirmation(publishable, path)) {
    logger.info('Publishing cancelled');
    return;
  }

  const host = getBaseUrl(settings.instanceHost);
  const batch = await publishBatch(publishable, concurrency, settings, host);
  let failed = batch.failed;
  if (batch.retry.length) {
    const { default: inquirer } = await import('inquirer');
    const { retry } = await inquirer.prompt([{
      type: 'confirm', name: 'retry', message: 'Retry publishing the failed articles?', default: false,
    }]);
    if (retry) {
      const retried = await publishBatch(batch.retry, concurrency, settings, host);
      failed += retried.failed - batch.retry.length;
    }
  }
  if (failed) process.exitCode = 1;
}
