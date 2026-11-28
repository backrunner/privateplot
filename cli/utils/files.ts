import { constants } from 'node:fs';
import { copyFile, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, extname } from 'node:path';

/** Keep the original note intact if writing its publication metadata fails. */
export async function editMarkdownFile(path: string, edit: (source: string) => string): Promise<void> {
  const target = await realpath(path);
  const source = await readFile(target, 'utf8');
  const updated = edit(source);
  if (updated === source) return;
  const temporary = join(dirname(target), `.privateplot-${randomUUID()}.tmp`);
  await copyFile(target, temporary, constants.COPYFILE_EXCL);
  try {
    await writeFile(temporary, updated);
    if (await readFile(target, 'utf8') !== source) throw new Error('The note changed while saving publication metadata');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function isMarkdownFile(filePath: string): Promise<boolean> {
  try {
    const stats = await stat(filePath);
    return stats.isFile() && extname(filePath).toLowerCase() === '.md';
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function findMarkdownFiles(directory: string): Promise<string[]> {
  const files: string[] = [];

  async function scan(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const path = join(dir, entry.name);

      if (entry.isDirectory()) {
        // Skip node_modules and .git etc. directories
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
          await scan(path);
        }
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
        files.push(path);
      }
    }
  }

  await scan(directory);
  return files;
}
