import chalk from 'chalk';
import Table from 'cli-table3';

import type { Settings } from '../types';
import { apiRequest } from '../utils/api';
import { logger } from '../utils/logger';

interface ArticlesResponse {
  articles: Array<{
    id: string;
    title: string;
    createdAt: string;
    updatedAt?: string;
  }>;
  total: number;
}

export async function listArticles(settings: Settings) {
  try {
    logger.info('Fetching articles...');
    const result = await apiRequest<ArticlesResponse>(settings, { path: '/api/internal/articles' });
    if (!result.success || !result.data) throw new Error(result.error || 'Invalid articles response');
    const data = result.data;
    const articles = data.articles;

    if (articles.length === 0) {
      logger.info('No articles found');
      return;
    }

    const table = new Table({
      head: [
        chalk.cyan('ID'),
        chalk.cyan('Title'),
        chalk.cyan('Created At'),
        chalk.cyan('Updated At'),
      ],
      colWidths: [36, 40, 25, 25],
      wordWrap: true,
    });

    articles.forEach((article) => {
      table.push([
        article.id || 'N/A',
        article.title,
        article.createdAt,
        article.updatedAt || 'N/A',
      ]);
    });

    console.log(table.toString());
    logger.info(`Total articles: ${data.total}`);
  } catch (error) {
    logger.error(`Error fetching articles: ${error}`);
    process.exit(1);
  }
}
