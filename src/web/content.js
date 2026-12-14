import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, renderMarkdown, wordCount } from './markdown.js';

export const CONTENT_DIR = path.join(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), 'content');
export const REQUIRED_FIELDS = ['title', 'description', 'date', 'author'];

export async function loadPosts(dir = path.join(CONTENT_DIR, 'blog')) {
  let files = [];
  try {
    files = (await readdir(dir)).filter((file) => file.endsWith('.md'));
  } catch {
    return [];
  }
  const posts = await Promise.all(files.map(async (file) => {
    const source = await readFile(path.join(dir, file), 'utf8');
    const { data, body } = parseFrontmatter(source);
    const { html, headings } = renderMarkdown(body);
    const words = wordCount(body);
    return {
      slug: file.replace(/\.md$/, ''),
      title: data.title ?? file,
      description: data.description ?? '',
      date: data.date ?? '',
      author: data.author ?? '',
      tags: Array.isArray(data.tags) ? data.tags : data.tags ? [data.tags] : [],
      data,
      body,
      html,
      headings,
      words,
      minutes: Math.max(1, Math.round(words / 200))
    };
  }));
  return posts.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.title.localeCompare(b.title));
}
