import { program } from 'commander';
import { publishArticle } from './commands/publish';
import { handleSettings } from './commands/settings';
import { deleteArticle } from './commands/delete';
import { addLink, modifyLink, deleteLink, listLinks } from './commands/links';
import { listArticles } from './commands/list';
import { loadSettings } from './utils/config';
import { logger } from './utils/logger';

program
  .name('privateplot')
  .description('CLI tool for PrivatePlot')
  .version('0.1.0');

program
  .command('publish')
  .description('Publish an article to PrivatePlot instance')
  .argument('[path]', 'markdown file or directory to publish', '.')
  .option('-c, --concurrency <number>', 'number of concurrent publish operations', '10')
  .action(async (path: string, options: { concurrency: string }) => {
    try {
      const settings = await loadSettings();
      const concurrency = Number(options.concurrency);

      if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
        logger.error('Concurrency must be a positive integer');
        process.exit(1);
      }

      await publishArticle(path, settings, { concurrency });
    } catch (error) {
      logger.error(`Error publishing article: ${error}`);
      process.exit(1);
    }
  });

program
  .command('delete')
  .description('Delete an article from PrivatePlot instance')
  .argument('<file>', 'markdown file to delete')
  .action(async (file: string) => {
    try {
      const settings = await loadSettings();
      await deleteArticle(file, settings);
    } catch (error) {
      logger.error(`Error deleting article: ${error}`);
      process.exit(1);
    }
  });

program
  .command('settings')
  .description('Configure PrivatePlot settings')
  .option('--host <host>', 'Set instance hostname')
  .option('--token [token]', 'Set internal auth token (omit value to enter securely)')
  .option('--token-stdin', 'Read internal auth token from stdin')
  .action(handleSettings);

const links = program
  .command('links')
  .description('Manage friend links');

links
  .command('add')
  .description('Add a new friend link')
  .action(async () => {
    try {
      const settings = await loadSettings();
      await addLink(settings);
    } catch (error) {
      logger.error(`Error adding friend link: ${error}`);
      process.exit(1);
    }
  });

links
  .command('modify')
  .description('Modify an existing friend link')
  .action(async () => {
    try {
      const settings = await loadSettings();
      await modifyLink(settings);
    } catch (error) {
      logger.error(`Error modifying friend link: ${error}`);
      process.exit(1);
    }
  });

links
  .command('delete')
  .description('Delete a friend link')
  .action(async () => {
    try {
      const settings = await loadSettings();
      await deleteLink(settings);
    } catch (error) {
      logger.error(`Error deleting friend link: ${error}`);
      process.exit(1);
    }
  });

links
  .command('list')
  .description('List all friend links')
  .action(async () => {
    try {
      const settings = await loadSettings();
      await listLinks(settings);
    } catch (error) {
      logger.error(`Error listing friend links: ${error}`);
      process.exit(1);
    }
  });

program
  .command('list')
  .description('List all articles')
  .action(async () => {
    try {
      const settings = await loadSettings();
      await listArticles(settings);
    } catch (error) {
      logger.error(`Error listing articles: ${error}`);
      process.exit(1);
    }
  });

await program.parseAsync();
