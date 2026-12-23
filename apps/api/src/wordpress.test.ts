import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineConfig, renderRichText } from '@brace-cms/schema';
import { openDb } from './db.ts';
import { importWordpress, type WordpressMapping } from './wordpress.ts';
import { htmlToRichText } from './wordpress-html.ts';

const html = (source: string) => {
	const { doc, problems, images } = htmlToRichText(source, (link) => link.startsWith('https://www.youtube.com/'));
	return { html: renderRichText(doc), doc, problems, images };
};

describe('WordPress HTML', () => {
	it('keeps what rich text has', () => {
		const source =
			'<h1>Title</h1><p>One <strong>bold</strong> <a href="https://example.com">link</a> &amp; more&hellip;</p>' +
			'<ul><li>a<li><em>b</em></li></ul><blockquote><p>q</p></blockquote><pre><code class="language-js">a &lt; b\n  c</code></pre><hr>';
		expect(html(source).html).toBe(
			'<h2>Title</h2><p>One <strong>bold</strong> <a href="https://example.com">link</a> &amp; more…</p>' +
				'<ul><li><p>a</p></li><li><p><em>b</em></p></li></ul><blockquote><p>q</p></blockquote><pre><code class="language-js">a &lt; b\n  c</code></pre><hr>',
		);
	});

	it('leaves what only looks like an entity or a mark as it is', () => {
		const { html: out, doc } = html('<p>&constructor; &toString; <constructor>a</constructor></p>');
		expect(out).toBe('<p>&amp;constructor; &amp;toString; a</p>');
		expect(JSON.stringify(doc)).not.toContain('marks');
	});

	it('reads the paragraphs of the classic editor', () => {
		expect(html('First line\nsecond\n\nNew paragraph').html).toBe('<p>First line<br>second</p><p>New paragraph</p>');
	});

	it('turns players and lone links into embeds, and reports what it leaves out', () => {
		const result = html(
			'<!-- wp:embed -->\n<figure><div>\nhttps://www.youtube.com/watch?v=abcdefghijk\n</div></figure>' +
				'<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe><script>alert(1)</script>' +
				'<p><a href="javascript:alert(1)">bad</a> <img src="https://example.com/a.png" alt="A"> [gallery ids="1"]</p>',
		);
		expect(result.doc.content!.map((n) => n.type)).toEqual(['embed', 'embed', 'paragraph']);
		expect(result.html).not.toContain('alert');
		expect(result.images).toEqual([{ src: 'https://example.com/a.png', alt: 'A' }]);
		expect(result.problems.join('\n')).toMatch(/gallery[\s\S]*script[\s\S]*unsafe[\s\S]*media library/);
	});
});

const config = defineConfig({
	collections: [
		{ slug: 'authors', fields: [{ name: 'name', type: 'text' }] },
		{
			slug: 'categories',
			useAsTitle: 'title',
			tree: true,
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug' },
			],
		},
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'richText' },
				{ name: 'summary', type: 'textarea' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'categories', type: 'relation', to: 'categories', many: true },
				{ name: 'tags', type: 'tags' },
				{ name: 'cover', type: 'upload' },
			],
		},
	],
});

const mapping: WordpressMapping = {
	authors: { collection: 'authors', fields: { name: 'name' } },
	categories: { collection: 'categories', fields: { name: 'title', slug: 'slug', parent: 'parent' } },
	posts: {
		collection: 'posts',
		fields: {
			title: 'title',
			slug: 'slug',
			content: 'body',
			excerpt: 'summary',
			author: 'author',
			categories: 'categories',
			tags: 'tags',
			image: 'cover',
		},
	},
};

const item = (id: number, type: string, extra: string) =>
	`<item><title>${type === 'post' ? 'Hello &amp; welcome' : 'Photo'}</title><wp:post_id>${id}</wp:post_id><wp:post_type>${type}</wp:post_type>${extra}</item>`;
const cdata = (text: string) => `<![CDATA[${text}]]>`;
const xml = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>
<wp:author><wp:author_login>ana</wp:author_login><wp:author_display_name>${cdata('Ana')}</wp:author_display_name></wp:author>
<wp:category><wp:category_nicename>news</wp:category_nicename><wp:cat_name>${cdata('News')}</wp:cat_name></wp:category>
<wp:category><wp:category_nicename>local</wp:category_nicename><wp:category_parent>news</wp:category_parent><wp:cat_name>${cdata('Local')}</wp:cat_name></wp:category>
<wp:tag><wp:tag_slug>sqlite</wp:tag_slug><wp:tag_name>${cdata('SQLite')}</wp:tag_name></wp:tag>
${item(
	1,
	'post',
	`<dc:creator>${cdata('ana')}</dc:creator><content:encoded>${cdata('<p>Body </item> text</p>')}</content:encoded>
	<excerpt:encoded>${cdata('Short <b>one</b>')}</excerpt:encoded><wp:status>publish</wp:status><wp:post_name>hello</wp:post_name>
	<wp:post_date_gmt>2020-05-04 10:00:00</wp:post_date_gmt>
	<category domain="category" nicename="local">${cdata('Local')}</category><category domain="post_tag" nicename="sqlite">${cdata('SQLite')}</category>
	<wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>${cdata('2')}</wp:meta_value></wp:postmeta>`,
)}
${item(2, 'attachment', '<wp:attachment_url>https://example.com/up/photo.png</wp:attachment_url><wp:status>inherit</wp:status>')}
${item(3, 'nav_menu_item', '')}
</channel></rss>`;

// the smallest PNG header that says its size
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000003', 'hex');
const fetchFn = (async () => new Response(png)) as typeof fetch;

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'brace-wp-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('WordPress import', () => {
	const rows = (db: ReturnType<typeof openDb>, collection: string) =>
		(db.prepare('SELECT * FROM entries WHERE collection = ? ORDER BY id').all(collection) as any[]).map((r) => ({
			...r,
			data: JSON.parse(r.data),
		}));

	it('says what it would do, then does it, and again without copies', async () => {
		const db = openDb(':memory:');
		const dry = await importWordpress(db, config, xml, mapping, { uploadsDir: dir, dryRun: true, fetchFn });
		expect(dry).toMatchObject({ problems: [], created: 4, images: 1 });
		expect(dry.notes.join('\n')).toContain('nav_menu_item');
		expect(rows(db, 'posts')).toEqual([]);
		expect(existsSync(join(dir, 'wp-media-x'))).toBe(false);

		const done = await importWordpress(db, config, xml, mapping, { uploadsDir: dir, fetchFn });
		expect(done).toMatchObject({ problems: [], created: 4 });
		const [post] = rows(db, 'posts');
		expect(post.id).toBe('wp-posts-1');
		expect(post.published_at).toBe('2020-05-04T10:00:00.000Z');
		expect(post.data).toMatchObject({
			title: 'Hello & welcome',
			slug: 'hello',
			summary: 'Short one',
			tags: ['SQLite'],
		});
		// the stray </item> in the HTML didn't end the export's item early, and is dropped
		expect(renderRichText(post.data.body)).toBe('<p>Body  text</p>');
		const [local, news] = ['Local', 'News'].map((title) => rows(db, 'categories').find((r) => r.data.title === title));
		expect([local.data.title, local.data.parent]).toEqual(['Local', news.id]);
		expect(post.data.categories).toEqual([local.id]);
		expect(rows(db, 'authors')[0].data.name).toBe('Ana');
		const media = db.prepare('SELECT * FROM media').get() as any;
		expect(post.data.cover).toBe(media.id);
		expect(media).toMatchObject({ filename: 'photo.png', width: 2, height: 3, alt: 'Photo' });
		expect(existsSync(join(dir, media.id, 'photo.png'))).toBe(true);

		const again = await importWordpress(db, config, xml, mapping, { uploadsDir: dir, fetchFn });
		expect(again).toMatchObject({ created: 0, updated: 4 });
	});

	it('refuses a wrong mapping or file, and reports images it cannot get', async () => {
		const db = openDb(':memory:');
		const bad = await importWordpress(
			db,
			config,
			xml,
			{ posts: { collection: 'posts', fields: { title: 'nope' } } },
			{ uploadsDir: dir },
		);
		expect(bad.problems).toEqual(['mapping posts: "posts" has no field "nope"']);
		await expect(importWordpress(db, config, '<html></html>', mapping, { uploadsDir: dir })).rejects.toThrow(
			'not a WordPress export',
		);
		const gone = (async () => new Response('', { status: 404 })) as typeof fetch;
		const result = await importWordpress(db, config, xml, mapping, { uploadsDir: dir, fetchFn: gone });
		expect(result.problems).toEqual([]);
		expect(result.notes.join('\n')).toContain('was not downloaded');
		expect(rows(db, 'posts')[0].data.cover).toBeUndefined();
	});
});
