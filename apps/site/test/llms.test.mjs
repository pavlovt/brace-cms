// llms.txt, llms-full.txt and the `.md` of every docs page. The functions are pure (src/lib/llms.ts), so they run
// here on a few pages; the last test checks the build, and is skipped when there is none.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describe, indexPage, llmsFull, llmsTxt, markdown, site } from '../src/lib/llms.ts';

const guides = [
	{ slug: 'media', title: 'Media', intro: 'Uploads and images. More.', source: '# Media\n\nUploads and images.' },
];
const pages = [indexPage('Docs', 'Everything.', guides), ...guides];

test('llms.txt keeps the reference, says the size of llms-full.txt and lists every page', () => {
	const text = llmsTxt('# x\n\n> Summary.\n\n## Config\n', pages);
	assert.match(text, /> Summary\.\n\nEverything in one file: \S+\/llms-full\.txt \(\d+ KB\)\n\n## Config/);
	assert.ok(text.includes(`- [Docs](${site}/docs/index.md): Everything.`));
	assert.ok(text.includes(`- [Media](${site}/docs/media.md): Uploads and images.\n`));
});

test('llms-full.txt has each page with its title and URL', () => {
	assert.ok(llmsFull(pages).includes(`# Media\n\n${site}/docs/media.md\n\nUploads and images.`));
});

test('links in a copy are absolute, and code is left alone', () => {
	assert.equal(markdown('[a](media.md#x) `[b](c.md)`'), `[a](${site}/docs/media.md#x) \`[b](c.md)\``);
	assert.ok(markdown('[s](../../examples/store)').includes('github.com/pavlovt/brace-cms/blob/main/examples/store'));
	assert.equal(describe('See [the docs](a.md), e.g. this. Then that.'), 'See the docs, e.g. this.');
});

const built = (name) => new URL(`../build/${name}`, import.meta.url);

test('the build has every guide in llms.txt and a file for every link in it', { skip: !existsSync(built('')) }, () => {
	const index = readFileSync(built('llms.txt'), 'utf8');
	const links = [...index.matchAll(/https:\/\/pavlovt\.github\.io\/brace-cms\/([\w/.-]+\.(?:md|txt))/g)];
	for (const [, path] of links) assert.ok(existsSync(built(path)), path);
	const guideFiles = readdirSync(new URL('../../../docs/guide/', import.meta.url)).filter((f) => f.endsWith('.md'));
	for (const file of ['index.md', ...guideFiles]) assert.ok(index.includes(`](${site}/docs/${file})`), file);
});
