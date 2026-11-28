import inquirer from 'inquirer';
import { logger } from '../utils/logger';
import type { Settings } from '../types';
import Table from 'cli-table3';
import chalk from 'chalk';
import { apiRequest } from '../utils/api';

interface FriendLink {
  id: string;
  name: string;
  url: string;
  description: string | null;
  avatar: string | null;
  status: 'active' | 'inactive';
}

/** Input that clears an optional field when modifying a link. */
const CLEAR_VALUE = '-';

/**
 * Validate an http(s) URL answer.
 * @param optional - Whether an empty answer (or the clear marker) is accepted
 */
const validateUrl = (optional: boolean, allowClear = false) => (input: string): true | string => {
  if (optional && (!input.trim() || (allowClear && input === CLEAR_VALUE))) return true;
  const isHttpUrl = URL.canParse(input) && /^https?:$/.test(new URL(input).protocol);
  return isHttpUrl || 'Please enter a valid http(s) URL';
};

export async function addLink(settings: Settings) {
  const answers = await inquirer.prompt([
    {
      type: 'input',
      name: 'name',
      message: 'Enter friend link name:',
      validate: (input) => input.trim().length > 0 || 'Name cannot be empty',
    },
    {
      type: 'input',
      name: 'url',
      message: 'Enter friend link URL:',
      validate: validateUrl(false),
    },
    {
      type: 'input',
      name: 'description',
      message: 'Enter friend link description (optional):',
    },
    {
      type: 'input',
      name: 'avatar',
      message: 'Enter avatar URL (optional):',
      validate: validateUrl(true),
    },
    {
      type: 'list',
      name: 'status',
      message: 'Select status:',
      choices: [
        { name: 'Active', value: 'active' },
        { name: 'Inactive', value: 'inactive' },
      ],
      default: 'active',
    },
  ]);

  const result = await apiRequest(settings, {
    method: 'POST',
    path: '/api/internal/friend-links',
    body: answers
  });

  if (!result.success) {
    throw new Error(`Failed to add: ${result.error}`);
  }

  logger.success('Friend link added successfully!');
}

export async function modifyLink(settings: Settings) {
  const linksResult = await apiRequest<FriendLink[]>(settings, {
    path: '/api/internal/friend-links'
  });

  if (!linksResult.success) {
    throw new Error(linksResult.error || 'Failed to get friend links list');
  }

  const links = linksResult.data || [];
  if (links.length === 0) {
    logger.info('No friend links found');
    return;
  }

  const { linkId } = await inquirer.prompt([
    {
      type: 'list',
      name: 'linkId',
      message: 'Select friend link to modify:',
      choices: links.map((link: FriendLink) => ({
        name: `${link.name} (${link.url})`,
        value: link.id,
      })),
    },
  ]);

  const currentLink = links.find((link: FriendLink) => link.id === linkId);
  if (!currentLink) {
    throw new Error('Selected friend link not found');
  }

  const answers = await inquirer.prompt([
    {
      type: 'input',
      name: 'name',
      message: 'Enter new name (leave empty to keep current):',
      default: currentLink.name,
    },
    {
      type: 'input',
      name: 'url',
      message: 'Enter new URL (leave empty to keep current):',
      default: currentLink.url,
      validate: validateUrl(false),
    },
    {
      type: 'input',
      name: 'description',
      message: `Enter new description (leave empty to keep current, "${CLEAR_VALUE}" to clear):`,
      default: currentLink.description ?? undefined,
    },
    {
      type: 'input',
      name: 'avatar',
      message: `Enter new avatar URL (leave empty to keep current, "${CLEAR_VALUE}" to clear):`,
      default: currentLink.avatar ?? undefined,
      validate: validateUrl(true, true),
    },
    {
      type: 'list',
      name: 'status',
      message: 'Select new status:',
      choices: [
        { name: 'Active', value: 'active' },
        { name: 'Inactive', value: 'inactive' },
      ],
      default: currentLink.status,
    },
  ]);

  const updateData = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => [key, (key === 'avatar' || key === 'description') && value === CLEAR_VALUE ? null : value])
  );

  const updateResult = await apiRequest(settings, {
    method: 'PUT',
    path: `/api/internal/friend-links/${linkId}`,
    body: updateData
  });

  if (!updateResult.success) {
    throw new Error(`Failed to modify: ${updateResult.error}`);
  }

  logger.success('Friend link modified successfully!');
}

export async function deleteLink(settings: Settings) {
  const linksResult = await apiRequest<FriendLink[]>(settings, {
    path: '/api/internal/friend-links'
  });

  if (!linksResult.success) {
    throw new Error(linksResult.error || 'Failed to get friend links list');
  }

  const links = linksResult.data || [];
  if (links.length === 0) {
    logger.info('No friend links found');
    return;
  }

  const { linkId } = await inquirer.prompt([
    {
      type: 'list',
      name: 'linkId',
      message: 'Select friend link to delete:',
      choices: links.map((link: FriendLink) => ({
        name: `${link.name} (${link.url})`,
        value: link.id,
      })),
    },
  ]);

  const { confirm } = await inquirer.prompt([
    {
      type: 'confirm',
      name: 'confirm',
      message: 'Are you sure you want to delete this friend link? This action cannot be undone',
      default: false,
    },
  ]);

  if (!confirm) {
    logger.info('Operation cancelled');
    return;
  }

  const deleteResult = await apiRequest(settings, {
    method: 'DELETE',
    path: `/api/internal/friend-links/${linkId}`
  });

  if (!deleteResult.success) {
    throw new Error(`Failed to delete: ${deleteResult.error}`);
  }

  logger.success('Friend link deleted successfully!');
}

export async function listLinks(settings: Settings) {
  const linksResult = await apiRequest<FriendLink[]>(settings, {
    path: '/api/internal/friend-links'
  });

  if (!linksResult.success) {
    throw new Error(linksResult.error || 'Failed to get friend links list');
  }

  const links = linksResult.data || [];
  if (links.length === 0) {
    logger.info('No friend links found');
    return;
  }

  const table = new Table({
    head: ['Name', 'URL', 'Description', 'Status'],
    style: {
      head: ['cyan'],
      border: ['gray'],
    },
    wordWrap: true,
    wrapOnWordBoundary: true,
  });

  links.forEach((link) => {
    table.push([
      link.name,
      link.url,
      link.description || '-',
      link.status === 'active'
        ? chalk.green('Active')
        : chalk.yellow('Inactive'),
    ]);
  });

  console.log(table.toString());
  logger.info(`Total: ${links.length} links`);
}
