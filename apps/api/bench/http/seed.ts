// Writes the data of the benchmark straight into the tables: through the API a million posts would take hours. The
// same size and start value give the same rows. The indexes, `entry_refs` and the search index are made afterwards,
// by the first start of the application (`server.ts`).
import type { DatabaseSync } from 'node:sqlite';
import { random } from '../load/index.js';
import { categories, locales, model } from './config.ts';

/** Raise it when the rows change: a database that was made before is then made again. */
export const seedVersion = 1;

/** How many rows there are of everything, from the number of posts. */
export const countsOf = (posts: number) => ({
	posts,
	authors: Math.max(50, Math.round(posts / 500)),
	topics: Math.min(2000, Math.max(50, Math.round(posts / 100))),
	guides: Math.max(100, Math.round(posts / 20)),
	media: Math.max(200, Math.round(posts / 10)),
	webhooks: 6,
	deliveries: Math.max(500, Math.round(posts / 5)),
	automations: 12,
	runs: Math.max(200, Math.round(posts / 10)),
	audit: Math.max(1000, Math.round(posts / 2)),
	trash: Math.max(50, Math.round(posts / 100)),
	redirects: Math.max(50, Math.round(posts / 100)),
	comments: Math.max(50, Math.round(posts / 100)),
	schedules: 100,
});

const words =
	'database backup release editor schema cache index search media access draft publish table column query server client request answer header token session author reader page site theme colour image picture gallery video sound story article chapter section paragraph sentence language translation locale currency price order product customer invoice payment delivery address country city river mountain forest garden kitchen bread butter coffee morning evening winter summer spring autumn window bridge station ticket journey harbour island market street corner village castle museum library school teacher student science physics history music concert theatre painting letter number measure weight distance height engine wheel battery sensor signal network cable circuit memory processor'.split(
		' ',
	);
const bulgarian =
	'база данни архив издание редактор схема кеш индекс търсене файл достъп чернова публикация таблица заявка сървър отговор страница сайт история статия език превод цена поръчка град река планина гора градина хляб сутрин вечер зима лято мост гара пътуване остров пазар улица музей училище музика писмо число'.split(
		' ',
	);
const arabic =
	'قاعدة بيانات نسخة إصدار محرر مخطط فهرس بحث ملف وصول مسودة نشر جدول خادم جواب صفحة موقع قصة مقال لغة ترجمة سعر طلب مدينة نهر جبل غابة حديقة خبز صباح مساء شتاء صيف جسر محطة رحلة جزيرة سوق شارع متحف مدرسة'.split(
		' ',
	);
const vocabulary = new Map([
	['en', words],
	['bg', bulgarian],
	['ar', arabic],
]);

/** One post in thirteen is a draft, which nobody finds without a token. */
export const isLive = (post: number) => post % 13 !== 5;

/** The newest entry; the others go back from here, so that the clock is not in the data. */
const newest = Date.UTC(2026, 11, 1);

export function seed(db: DatabaseSync, posts: number, start: number, log: (line: string) => void) {
	const counts = countsOf(posts);
	const next = random(start);
	const below = (n: number) => Math.floor(next() * n);
	/** Small numbers far more often than large ones: a few authors have most of the posts. */
	const skewed = (n: number) => Math.floor(n * next() ** 3);
	const text = (length: number, from = words) => {
		const parts: string[] = [];
		for (let i = 0; i < length; i++) parts.push(from[below(from.length)]);
		return parts.join(' ');
	};
	const at = (minutes: number) => new Date(newest - minutes * 60_000).toISOString();
	// what the application clears out after 30 days: within the last ten, whatever the number of rows
	const today = Date.now();
	const recent = (i: number, count: number) => new Date(today - (1 - i / count) * 10 * 86_400_000).toISOString();

	/** One transaction for each 20,000 rows, so that the memory stays small. */
	const fill = (name: string, count: number, row: (i: number) => void) => {
		const began = performance.now();
		for (let i = 0; i < count; ) {
			db.exec('BEGIN');
			for (const end = Math.min(count, i + 20_000); i < end; i++) row(i);
			db.exec('COMMIT');
		}
		if (count >= 100_000) log(`  ${name}: ${count} rows in ${Math.round((performance.now() - began) / 1000)} s`);
	};
	const entry = db.prepare(
		`INSERT INTO entries (id, collection, data, created_at, updated_at, published, published_at, stage, locale_changes)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const version = db.prepare(
		'INSERT INTO versions (collection, entry_id, kind, author, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
	);

	// what the application notes about localized fields: without it, the first start takes each map of languages for a
	// value from before the field was localized, and wraps it once more
	const localized = model.collections.flatMap(({ slug, fields }) => {
		const names = fields.filter((field) => field.localized).map((field) => field.name);
		return names.length ? [[slug, names]] : [];
	});
	db.prepare("INSERT INTO settings (key, value) VALUES ('localized_fields', ?)").run(
		JSON.stringify({ defaultLocale: locales[0], fields: Object.fromEntries(localized) }),
	);

	const media = db.prepare(
		`INSERT INTO media (id, filename, mime_type, size, width, height, alt, created_at, folder, tags, private)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	fill('media', counts.media, (i) => {
		const image = next() < 0.85;
		media.run(
			`m${i}`,
			`${words[below(words.length)]}-${i}.${image ? 'jpg' : 'pdf'}`,
			image ? 'image/jpeg' : 'application/pdf',
			10_000 + below(3_000_000),
			image ? 800 + below(3000) : null,
			image ? 600 + below(2000) : null,
			image ? text(5) : null,
			at(i * 7),
			next() < 0.6 ? words[below(20)] : null,
			next() < 0.4 ? JSON.stringify([words[below(40)], words[40 + below(40)]]) : null,
			next() < 0.05 ? 1 : 0,
		);
	});
	/** The public images: a private file or a document is no cover. */
	const images = (
		db.prepare("SELECT id FROM media WHERE private = 0 AND mime_type = 'image/jpeg' ORDER BY rowid").all() as {
			id: string;
		}[]
	).map((row) => row.id);

	fill('authors', counts.authors, (i) => {
		const data = JSON.stringify({
			name: `Author ${i}`,
			bio: { en: text(30), ...(i % 2 ? { bg: text(30, bulgarian) } : {}) },
			photo: images[below(images.length)],
		});
		entry.run(`a${i}`, 'authors', data, at(i), at(i), data, at(i), null, null);
	});
	fill('topics', counts.topics, (i) => {
		const data = JSON.stringify({ name: `Topic ${i} ${text(2)}`, slug: `topic-${i}` });
		entry.run(`t${i}`, 'topics', data, at(i), at(i), data, at(i), null, null);
	});

	fill('posts', posts, (i) => {
		const title: Record<string, string> = {};
		const summary: Record<string, string> = {};
		const changes: Record<string, string> = {};
		// English always, Bulgarian for most, Arabic for some
		for (const locale of locales.slice(0, next() < 0.4 ? 1 : next() < 0.7 ? 2 : 3)) {
			title[locale] = `${text(4 + below(5), vocabulary.get(locale))} ${i}`;
			summary[locale] = text(10 + below(20), vocabulary.get(locale));
			changes[locale] = at(i);
		}
		// most are a few paragraphs, one in ten is long and one in a hundred very long, about 50 kB
		const size = next();
		const data: Record<string, unknown> = {
			title,
			summary,
			body: text(size < 0.01 ? 7000 : size < 0.1 ? 600 + below(600) : 20 + below(100)),
			code: `code-${i}`,
			rank: i,
			category: categories[below(categories.length)],
			tags: Array.from({ length: below(4) }, () => words[below(60)]).filter((tag, at, all) => all.indexOf(tag) === at),
			author: `a${skewed(counts.authors)}`,
			topics: [...new Set(Array.from({ length: 1 + below(5) }, () => `t${skewed(counts.topics)}`))],
			related: i > 10 ? [...new Set(Array.from({ length: below(4) }, () => `p${below(i)}`))] : [],
			cover: next() < 0.7 ? images[below(images.length)] : null,
		};
		const json = JSON.stringify(data);
		const published = !isLive(i) ? null : i % 14 === 3 ? JSON.stringify({ ...data, rank: i + 1 }) : json;
		entry.run(
			`p${i}`,
			'posts',
			json,
			at(i + 60),
			at(i),
			published,
			published && at(i),
			null,
			JSON.stringify({ title: changes, summary: changes }),
		);
		// one post in five has a history, and one in a thousand a long one
		const versions = i % 1000 === 0 ? 100 : i % 5 === 0 ? 1 + below(4) : 0;
		for (let v = 0; v < versions; v++)
			version.run(
				'posts',
				`p${i}`,
				v % 4 === 3 ? 'publish' : 'save',
				'editor@example.test',
				json,
				at(i + versions - v),
			);
	});

	fill('guides', counts.guides, (i) => {
		const content = Array.from({ length: 3 + below(10) }, () => ({
			type: 'paragraph',
			content: [{ type: 'text', text: text(30) }],
		}));
		const data = JSON.stringify({
			title: `Guide ${i} ${text(4)}`,
			content: { type: 'doc', content },
			author: `a${below(counts.authors)}`,
		});
		const live = next() < 0.9;
		const stage = live ? 'approved' : next() < 0.5 ? 'review' : null;
		entry.run(`g${i}`, 'guides', data, at(i * 3), at(i * 3), live ? data : null, live ? at(i * 3) : null, stage, null);
	});

	const webhook = db.prepare(
		'INSERT INTO webhooks (id, name, url, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
	);
	fill('webhooks', counts.webhooks, (i) => {
		const events = i % 2 ? ['entry.publish', 'entry.unpublish'] : ['entry.publish', 'entry.delete'];
		// nothing is sent: the server of the benchmark answers these calls itself
		webhook.run(
			`w${i}`,
			`Hook ${i}`,
			`https://hook-${i}.example.test/`,
			JSON.stringify(events),
			`s${i}`,
			i < 4 ? 1 : 0,
			at(i),
		);
	});
	const delivery = db.prepare(
		`INSERT INTO webhook_deliveries (webhook_id, event, payload, status, attempts, next_attempt_at, created_at)
		 VALUES (?, 'entry.publish', ?, ?, ?, NULL, ?)`,
	);
	const attempt = db.prepare(
		'INSERT INTO webhook_attempts (delivery_id, at, status_code, error, duration_ms) VALUES (?, ?, ?, ?, ?)',
	);
	fill('deliveries', counts.deliveries, (i) => {
		const time = recent(i, counts.deliveries);
		const failed = next() < 0.05;
		const payload = JSON.stringify({
			event: 'entry.publish',
			collection: 'posts',
			id: `p${below(posts)}`,
			text: text(20),
		});
		const { lastInsertRowid } = delivery.run(
			`w${below(counts.webhooks)}`,
			payload,
			failed ? 'failed' : 'success',
			failed ? 5 : 1,
			time,
		);
		for (let n = failed ? 5 : 1; n > 0; n--)
			attempt.run(lastInsertRowid, time, failed ? 500 : 200, failed ? 'HTTP 500' : null, 20 + below(400));
	});

	const automation = db.prepare(
		"INSERT INTO automations (id, definition, created_by, created_at, updated_at) VALUES (?, ?, 'editor@example.test', ?, ?)",
	);
	fill('automations', counts.automations, (i) => {
		const definition = {
			name: `automation-${i}`,
			as: 'editor',
			on: { event: i % 2 ? 'entry.published' : 'entry.updated', collection: i % 3 ? 'posts' : 'guides' },
			// a rank no post has: the conditions are read on every write, and nothing is started
			if: { rank: { lt: -1 } },
			do: [{ set: { code: 'automated' } }],
		};
		automation.run(`au${i}`, JSON.stringify(definition), at(i), at(i));
	});
	const run = db.prepare(
		`INSERT INTO automation_runs (automation_id, source, trigger, status, step, log, created_at, finished_at)
		 VALUES (?, 'db', ?, ?, 1, '[]', ?, ?)`,
	);
	fill('automation runs', counts.runs, (i) => {
		const time = recent(i, counts.runs);
		const trigger = JSON.stringify({ event: 'entry.published', collection: 'posts', id: `p${below(posts)}` });
		run.run(`au${below(counts.automations)}`, trigger, next() < 0.95 ? 'success' : 'failed', time, time);
	});

	const audit = db.prepare(
		`INSERT INTO audit_log (at, actor_type, actor, actor_id, action, collection, entry_id, details, ip)
		 VALUES (?, 'user', 'editor@example.test', 'u0', ?, 'posts', ?, ?, '192.0.2.1')`,
	);
	fill('audit log', counts.audit, (i) => {
		const action = next() < 0.7 ? 'entry.update' : 'entry.publish';
		audit.run(recent(i, counts.audit), action, `p${below(posts)}`, JSON.stringify({ fields: ['title'] }));
	});

	const trash = db.prepare(
		`INSERT INTO trash (id, collection, data, created_at, updated_at, deleted_at, deleted_by)
		 VALUES (?, 'posts', ?, ?, ?, ?, 'editor@example.test')`,
	);
	fill('trash', counts.trash, (i) => {
		const data = JSON.stringify({ title: { en: `Deleted ${i}` }, body: text(80), cover: images[below(images.length)] });
		trash.run(`d${i}`, data, at(i), at(i), recent(i, counts.trash));
	});
	const redirect = db.prepare(
		`INSERT INTO redirects (id, from_path, to_path, collection, entry_id, status, created_at)
		 VALUES (?, ?, ?, 'posts', ?, 301, ?)`,
	);
	fill('redirects', counts.redirects, (i) => {
		redirect.run(`r${i}`, `/old/${i}`, `/new/${i}`, `p${below(posts)}`, at(i));
	});
	const comment = db.prepare(
		`INSERT INTO comments (id, collection, entry_id, author_id, author_email, body, task, created_at, updated_at)
		 VALUES (?, 'posts', ?, 'u0', 'editor@example.test', ?, ?, ?, ?)`,
	);
	fill('comments', counts.comments, (i) => {
		comment.run(`c${i}`, `p${below(posts)}`, text(15), i % 3 ? 0 : 1, at(i), at(i));
	});
	const schedule = db.prepare(
		"INSERT INTO schedules (collection, entry_id, action, at, author, created_at) VALUES ('posts', ?, 'publish', ?, 'editor@example.test', ?)",
	);
	fill('schedules', counts.schedules, (i) => {
		// far away: none is due while the benchmark runs
		schedule.run(`p${below(posts)}`, new Date(Date.UTC(2090, 0, 1) + i * 60_000).toISOString(), at(i));
	});
	return counts;
}
