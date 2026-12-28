import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPosts, REQUIRED_FIELDS } from '../src/web/content.js';
import { parseFrontmatter, renderMarkdown, renderInline } from '../src/web/markdown.js';

test('markdown renderer covers the subset the blog uses and escapes HTML', () => {
  const { html, headings } = renderMarkdown('## Título `x`\n\nTexto **forte** e *leve* com [link](https://a.com) e <script>.\n\n- um\n- dois\n\n1. primeiro\n2. segundo\n\n> citação\n\n```css\na{b:c}\n```');
  assert.match(html, /<h2 id="titulo-x">Título <code>x<\/code><\/h2>/);
  assert.match(html, /<strong>forte<\/strong> e <em>leve<\/em>/);
  assert.match(html, /<a href="https:\/\/a.com" rel="noopener noreferrer" target="_blank">link<\/a>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<ul><li>um<\/li><li>dois<\/li><\/ul>/);
  assert.match(html, /<ol><li>primeiro<\/li><li>segundo<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>citação<\/p><\/blockquote>/);
  assert.match(html, /<pre><code class="language-css">a\{b:c\}<\/code><\/pre>/);
  assert.deepEqual(headings.map((item) => item.id), ['titulo-x']);
  assert.equal(renderInline('[x](javascript:void)'), 'x');
});

test('frontmatter accepts lists and quoted values', () => {
  const { data, body } = parseFrontmatter('---\ntitle: "Olá: mundo"\ntags: [a, b]\n---\ncorpo');
  assert.equal(data.title, 'Olá: mundo');
  assert.deepEqual(data.tags, ['a', 'b']);
  assert.equal(body, 'corpo');
});

test('blog has at least three valid articles with sources', async () => {
  const posts = await loadPosts();
  assert.ok(posts.length >= 3, `found ${posts.length} articles`);
  for (const post of posts) {
    for (const field of REQUIRED_FIELDS) assert.ok(post.data[field], `${post.slug}: missing ${field}`);
    assert.match(post.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${post.slug}: slug`);
    assert.ok(!Number.isNaN(Date.parse(post.date)), `${post.slug}: date`);
    assert.ok(post.description.length <= 160, `${post.slug}: description over 160 characters`);
    assert.ok(post.words >= 600 && post.words <= 1600, `${post.slug}: ${post.words} words`);
    const sources = post.body.split(/^## Fontes\s*$/m)[1];
    assert.ok(sources, `${post.slug}: missing "## Fontes" section`);
    assert.ok((sources.match(/\]\(https?:\/\//g) ?? []).length >= 1, `${post.slug}: no source links`);
    assert.ok(!/<[a-z]/i.test(post.body.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')), `${post.slug}: raw HTML in markdown`);
  }
});
