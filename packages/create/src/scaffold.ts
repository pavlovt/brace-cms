import { readFileSync } from 'node:fs';

export const templates = ['blank', 'blog', 'site'] as const;
export type Template = (typeof templates)[number];

export const features = ['builder', 'docker', 'litestream', 'passkeys', 's3', 'images', 'single-file'] as const;
export type Feature = (typeof features)[number];

export const packageManagers = ['npm', 'pnpm', 'yarn', 'bun'] as const;
export type PackageManager = (typeof packageManagers)[number];

export interface Options {
	/** The package name and the name on the host. */
	name: string;
	template: Template;
	/** Write cms.seed.json with the example content of the template. */
	example: boolean;
	features: Feature[];
	/** Add a `types` script. */
	types: boolean;
	pm: PackageManager;
	/** The version of @brace-cms/cms to depend on (this package and the CMS are released together). */
	version: string;
}

/** What each template contains: the collections of the example project, and nothing else. */
export const collectionsOf: Record<Template, string[]> = {
	blank: ['pages'],
	blog: ['authors', 'posts'],
	site: ['authors', 'pages', 'posts'],
};

/** One sentence per template and feature, for the questions and --help. */
export const templateHints: Record<Template, string> = {
	blank: 'Pages only: a title, a slug, a body and blocks. The smallest start.',
	blog: 'Authors and posts, for a blog or a news page.',
	site: 'Pages with text and blocks, a blog and its authors. A whole small website.',
};

export const featureHints: Record<Feature, string> = {
	builder: 'Make and change content types in the admin instead of in code, while you work on your own computer.',
	docker: 'Files to run the site in a container, and to deploy it to Fly.io.',
	litestream: 'Container files that copy the database to a bucket as it changes, so a lost disk loses nothing.',
	passkeys: 'Let people sign in to the admin with a fingerprint, face or device PIN instead of a password.',
	s3: "Keep uploaded files in an S3 bucket (AWS, Cloudflare R2, Backblaze) instead of on the server's disk.",
	images: 'Install sharp, so images can be resized by adding ?w=800 to their address; without it the original is sent.',
	'single-file': 'Add a script that packs the whole site into one file or one program, which you can copy to a server.',
};

const templatesDir = new URL('../templates/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, templatesDir), 'utf8');

const seo = `const seo: Field = {
	name: 'seo',
	label: 'SEO',
	type: 'group',
	fields: [
		{ name: 'title', type: 'text', maxLength: 70 },
		{ name: 'description', type: 'textarea' },
	],
};
`;

/** The content model of each collection, as the source that goes into cms.config.ts. */
const collectionSource: Record<string, string> = {
	authors: `		{
			slug: 'authors',
			labels: { singular: 'Author', plural: 'Authors' },
			useAsTitle: 'name',
			fields: [
				{ name: 'name', type: 'text', required: true, maxLength: 100 },
				{ name: 'email', type: 'email', unique: true },
				{ name: 'bio', type: 'textarea' },
			],
		},`,
	pages: `		{
			slug: 'pages',
			labels: { singular: 'Page', plural: 'Pages' },
			useAsTitle: 'title',
			// websites can read published pages without a key
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'slug', type: 'slug' },
				{ name: 'summary', type: 'textarea' },
				{ name: 'body', type: 'richText' },
				// files to download, of any kind: picked from the media library, or dropped onto the field
				{ name: 'attachments', type: 'upload', many: true },
				// sections the editor can add, move and remove, shown after the body
				{
					name: 'blocks',
					type: 'blocks',
					blocks: [
						{
							slug: 'hero',
							label: 'Hero',
							fields: [
								{ name: 'heading', type: 'text', required: true },
								{ name: 'subheading', type: 'text' },
							],
						},
						{ slug: 'text', label: 'Text', fields: [{ name: 'body', type: 'richText', required: true }] },
						{
							slug: 'cta',
							label: 'Call to action',
							fields: [
								{ name: 'label', type: 'text', required: true },
								{ name: 'url', type: 'url', required: true },
							],
						},
					],
				},
				seo,
			],
		},`,
	posts: `		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'slug', type: 'slug' },
				{
					name: 'category',
					type: 'select',
					options: [
						{ value: 'news', label: 'News' },
						{ value: 'guide', label: 'Guide' },
						{ value: 'opinion', label: 'Opinion' },
					],
				},
				{ name: 'excerpt', type: 'textarea' },
				{ name: 'body', type: 'richText' },
				// files to download, of any kind: picked from the media library, or dropped onto the field
				{ name: 'attachments', type: 'upload', many: true },
				{ name: 'publishedOn', label: 'Published on', type: 'date' },
				{ name: 'readingTime', label: 'Reading time (min)', type: 'number', min: 0 },
				{ name: 'featured', type: 'boolean' },
				{ name: 'author', type: 'relation', to: 'authors' },
				seo,
			],
		},`,
};

function configSource(o: Options): string {
	const has = (f: Feature) => o.features.includes(f);
	const lines: string[] = [];
	lines.push(
		has('builder')
			? "import { defineConfig, fromSchema, type Field } from '@brace-cms/cms';\nimport schema from './cms.schema.json' with { type: 'json' };"
			: "import { defineConfig, type Field } from '@brace-cms/cms';",
	);
	lines.push('', seo, 'export default defineConfig({');
	if (has('passkeys')) {
		lines.push(
			'\t// change both to your domain when the site is online; passkeys need https there',
			"\tauth: { passkeys: { rpId: 'localhost', origins: ['http://localhost:4000'] } },",
		);
	}
	if (has('s3')) {
		lines.push(
			'\t// set these variables where the site runs; the endpoint is for Cloudflare R2, leave it out for AWS.',
			'\t// Until S3_BUCKET is set, uploads stay on the disk of the server.',
			'\tmedia: {',
			'\t\tstorage: process.env.S3_BUCKET',
			'\t\t\t? {',
			"\t\t\t\t\ttype: 's3',",
			'\t\t\t\t\tbucket: process.env.S3_BUCKET,',
			'\t\t\t\t\tendpoint: process.env.S3_ENDPOINT,',
			'\t\t\t\t\taccessKeyId: process.env.S3_KEY_ID!,',
			'\t\t\t\t\tsecretAccessKey: process.env.S3_SECRET!,',
			'\t\t\t\t}',
			'\t\t\t: undefined,',
			'\t},',
		);
	}
	lines.push('\tcollections: [');
	if (has('builder'))
		lines.push('\t\t// the ones made in the admin, saved in cms.schema.json', '\t\t...fromSchema(schema),');
	for (const slug of collectionsOf[o.template]) lines.push(collectionSource[slug]);
	lines.push('\t],', '});', '');
	return lines.join('\n');
}

function packageJson(o: Options): string {
	const has = (f: Feature) => o.features.includes(f);
	const scripts: Record<string, string> = { dev: 'brace-cms dev', start: 'brace-cms' };
	if (o.example) scripts.seed = 'brace-cms seed';
	if (o.types) scripts.types = 'brace-cms types';
	scripts.check = 'brace-cms check';
	scripts.backup = 'brace-cms backup';
	if (has('single-file')) scripts.build = 'brace-cms build';
	const dependencies: Record<string, string> = { '@brace-cms/cms': `^${o.version}` };
	if (has('passkeys')) dependencies['@simplewebauthn/server'] = '^13.0.0';
	if (has('images')) dependencies.sharp = '^0.35.6';
	const devDependencies: Record<string, string> = {};
	if (has('single-file')) devDependencies.esbuild = '^0.28.2';
	const pkg: Record<string, unknown> = { name: o.name, private: true, type: 'module', scripts, dependencies };
	if (Object.keys(devDependencies).length) pkg.devDependencies = devDependencies;
	pkg.engines = { node: '>=24' };
	return JSON.stringify(pkg, null, '\t') + '\n';
}

/** The example content of the template: the entries of the collections it has. */
function seedSource(o: Options): string {
	const all = JSON.parse(read('seed.json')) as { entries: { collection: string }[] };
	const keep = collectionsOf[o.template];
	return JSON.stringify({ entries: all.entries.filter((e) => keep.includes(e.collection)) }, null, '\t') + '\n';
}

function readme(o: Options): string {
	const has = (f: Feature) => o.features.includes(f);
	const run = (script: string) => (o.pm === 'npm' ? `npm run ${script}` : `${o.pm} run ${script}`);
	const out: string[] = [`# ${o.name}`, '', 'A [brace-cms](https://www.npmjs.com/package/@brace-cms/cms) project.', ''];
	out.push('## Run it', '', '```sh', run('dev') + '        # http://localhost:4000', '```', '');
	out.push(
		'The first time, the admin asks you to create the first account, an admin. Do this before anyone else can reach',
		'the server: until then, whoever opens it first gets the account.',
		'',
	);
	if (o.example) {
		const n = collectionsOf[o.template].join(', ');
		out.push(
			'## Example content',
			'',
			`\`cms.seed.json\` holds example content for ${n}. \`${run('seed')}\` loads it into a database that has no entries yet`,
			'(setting up did this once). To start over, delete the `data` folder and run it again. Delete `cms.seed.json` and',
			'the `seed` script when you no longer want it.',
			'',
		);
	}
	out.push(
		'## Your content',
		'',
		'The content model is in `cms.config.ts`; the data is in `data/cms.db`, one SQLite file.',
	);
	if (has('builder'))
		out.push(
			'With `dev`, admins also have **Content model** in the menu; what is made there is saved in `cms.schema.json`.',
		);
	out.push('');
	if (o.types)
		out.push(
			`\`${run('types')}\` writes \`cms-types.ts\`, types for the typed client (\`@brace-cms/cms/client\`).`,
			'',
		);
	if (has('s3'))
		out.push(
			'## Files in a bucket',
			'',
			'Set `S3_BUCKET`, `S3_KEY_ID`, `S3_SECRET` and, for a host other than AWS, `S3_ENDPOINT`, before you start the site.',
			'',
		);
	if (has('docker') || has('litestream')) {
		out.push('## Docker', '');
		if (has('docker'))
			out.push(
				'```sh',
				`docker build -t ${o.name} .`,
				`docker run -d -p 8080:8080 -v ${o.name}-data:/data ${o.name}`,
				'```',
				'',
				'The volume keeps your content. `fly.toml` is for `fly launch --no-deploy --copy-config`.',
				'',
			);
		if (has('litestream'))
			out.push(
				'`Dockerfile.litestream` is the same with Litestream copying the database to a bucket; it needs `LITESTREAM_REPLICA_URL` and the bucket keys.',
				'',
			);
	}
	if (has('single-file'))
		out.push(
			'## One file',
			'',
			`\`${run('build')}\` writes \`app.mjs\`: the content model, the API and the admin in one file. Run it with \`node app.mjs\`.`,
			'',
		);
	out.push('Guides: https://pavlovt.github.io/brace-cms/', '');
	return out.join('\n');
}

/** Notes for an AI coding assistant (AGENTS.md is read by most of them): the commands, and where the reference is. */
function agents(o: Options): string {
	const has = (f: Feature) => o.features.includes(f);
	const run = (script: string) => (o.pm === 'npm' ? `npm run ${script}` : `${o.pm} run ${script}`);
	const out = [
		`# ${o.name}`,
		'',
		'A [brace-cms](https://www.npmjs.com/package/@brace-cms/cms) project: a headless CMS in one Node process,',
		'with the content model in `cms.config.ts` and the data in one SQLite file (`data/cms.db`).',
		'',
		'## Reference',
		'',
		'- `node_modules/@brace-cms/cms/dist/llms.txt` is a dense reference for assistants (config, fields, queries,',
		'  hooks, webhooks, the typed client). Read it before changing the config or writing queries.',
		'- Guides: https://pavlovt.github.io/brace-cms/docs/',
		'',
		'## Commands',
		'',
		`- \`${run('check')}\` validates \`cms.config.ts\` alone, with no database. \`npx brace-cms check --json\` prints`,
		'  `{ ok, collections }` or `{ ok: false, error }`. Run it after every change to the config.',
		`- \`${run('dev')}\` runs the CMS on http://localhost:4000 and restarts when the config changes.`,
		'- `npx brace-cms doctor --json` checks the environment, database, storage and mail before a deploy.',
	];
	if (o.types) out.push(`- \`${run('types')}\` rewrites \`cms-types.ts\`; run it after the content model changes.`);
	if (o.example) out.push('- Delete the `data` folder and run `seed` to start again from `cms.seed.json`.');
	out.push(
		'',
		'## Rules',
		'',
		'- A collection or field is added in `cms.config.ts`; there are no migrations. A renamed field needs',
		"  `renamedFrom: 'old'`, then `npx brace-cms rename`.",
		'- Filter lists with `where[field][op]=value` (`eq`, `ne`, `in`, `nin`, `lt`, `lte`, `gt`, `gte`, `contains`,',
		'  `exists`), and send `select=title,slug` to get less back.',
		'- Writes make drafts; `?publish=1` or `POST /api/<slug>/<id>/publish` publishes.',
		'- An API key sees only the collections it was made for. Never put a key in the repository.',
		'- An assistant can also use the MCP server at `/api/mcp` with a read-only key: start with `describe_collection`.',
	);
	if (has('builder'))
		out.push('- Collections made in the admin with `dev` are saved in `cms.schema.json`; do not edit it by hand.');
	out.push('');
	return out.join('\n');
}

/** Every file of the project, by path (with `/`), as text. Pure: nothing is written here. */
export function scaffold(o: Options): Record<string, string> {
	const has = (f: Feature) => o.features.includes(f);
	const files: Record<string, string> = {
		'package.json': packageJson(o),
		'cms.config.ts': configSource(o),
		'tsconfig.json':
			JSON.stringify(
				{
					compilerOptions: {
						target: 'ES2023',
						module: 'NodeNext',
						moduleResolution: 'NodeNext',
						strict: true,
						skipLibCheck: true,
						noEmit: true,
						allowImportingTsExtensions: true,
						resolveJsonModule: true,
						types: ['node'],
					},
					include: ['*.ts'],
				},
				null,
				'\t',
			) + '\n',
		'.gitignore': 'node_modules\ndata\ndist\napp.mjs\n.env\n.env.*\n',
		'README.md': readme(o),
		'AGENTS.md': agents(o),
	};
	if (has('builder')) files['cms.schema.json'] = '{ "collections": [] }\n';
	if (o.example) files['cms.seed.json'] = seedSource(o);
	if (has('docker')) {
		files.Dockerfile = read('docker/Dockerfile');
		files['.dockerignore'] = read('docker/dockerignore');
		files['fly.toml'] = read('docker/fly.toml').replace('app = "my-cms"', `app = "${o.name}"`);
	}
	if (has('litestream')) {
		files['Dockerfile.litestream'] = read('docker/Dockerfile.litestream');
		files['litestream.yml'] = read('docker/litestream.yml');
		files['.dockerignore'] ??= read('docker/dockerignore');
	}
	return files;
}
