import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as p from '@clack/prompts';
import {
	featureHints,
	features,
	packageManagers,
	scaffold,
	templateHints,
	templates,
	type Feature,
	type Options,
	type PackageManager,
	type Template,
} from './scaffold.ts';

const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const help = `Usage: npm create @brace-cms@latest [dir] [options]

Starts a new brace-cms project in dir (default: my-site). Without options it asks;
with --yes, or when there is no terminal, it takes the defaults.

Options:
  --template <name>    ${templates.join(', ')} (default: site)
${templates.map((t) => `                         ${t.padEnd(6)} ${templateHints[t]}`).join('\n')}
  --example            Add example content (default). --no-example leaves it out.
  --features <list>    Comma-separated extras, none by default:
${features.map((f) => `                         ${f.padEnd(11)} ${featureHints[f]}`).join('\n')}
  --no-types           Don't add the "types" script
  --pm <name>          ${packageManagers.join(', ')} (default: the one that ran this)
  --no-install         Don't install the packages (this also skips the example content and the types)
  --no-git             Don't start a git repository
  -y, --yes            Ask nothing, take the defaults for what isn't given
  -h, --help           Show this help
  -v, --version        Show the version`;

function fail(message: string): never {
	console.error(`create-brace-cms: ${message}`);
	process.exit(1);
}

let args;
try {
	args = parseArgs({
		allowPositionals: true,
		options: {
			template: { type: 'string' },
			example: { type: 'boolean' },
			'no-example': { type: 'boolean' },
			features: { type: 'string' },
			'no-types': { type: 'boolean' },
			pm: { type: 'string' },
			'no-install': { type: 'boolean' },
			'no-git': { type: 'boolean' },
			yes: { type: 'boolean', short: 'y' },
			help: { type: 'boolean', short: 'h' },
			version: { type: 'boolean', short: 'v' },
		},
	});
} catch (error) {
	fail(`${(error as Error).message}\n\n${help}`);
}
const { values, positionals } = args;
if (values.help) {
	console.log(help);
	process.exit(0);
}
if (values.version) {
	console.log(version);
	process.exit(0);
}
if (positionals.length > 1) fail(`one folder at most, not "${positionals.join(' ')}"\n\n${help}`);
if (values.example && values['no-example']) fail('--example and --no-example together');

const oneOf = <T extends string>(what: string, list: readonly T[], value: string | undefined): T | undefined => {
	if (value === undefined) return undefined;
	if (!(list as readonly string[]).includes(value)) fail(`${what} takes ${list.join(', ')}, not "${value}"`);
	return value as T;
};
const template = oneOf('--template', templates, values.template);
const pm: PackageManager =
	oneOf('--pm', packageManagers, values.pm) ??
	(process.env.npm_config_user_agent?.match(/^(npm|pnpm|yarn|bun)\//)?.[1] as PackageManager | undefined) ??
	'npm';
const given = values.features
	?.split(',')
	.map((f) => f.trim())
	.filter(Boolean)
	.map((f) => oneOf('--features', features, f)!);

const interactive = !values.yes && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
const cancelled = (): never => {
	p.cancel('Cancelled, nothing was written.');
	process.exit(1);
};
const ask = async <T>(question: Promise<T>): Promise<Exclude<T, symbol>> => {
	const answer = await question;
	if (p.isCancel(answer)) return cancelled();
	return answer as Exclude<T, symbol>;
};

if (interactive) p.intro('Create a brace-cms project');

// where
let dir = positionals[0];
if (dir === undefined)
	dir = interactive
		? await ask(p.text({ message: 'Where should it go?', placeholder: 'my-site', defaultValue: 'my-site' }))
		: 'my-site';
const target = resolve(dir);
if (existsSync(target) && readdirSync(target).some((f) => f !== '.git')) fail(`${target} is not empty`);
const name =
	basename(target)
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, '-')
		.replace(/^[-._]+|-+$/g, '') || 'my-site';

// what
const chosenTemplate: Template =
	template ??
	(interactive
		? await ask(
				p.select<Template>({
					message: 'Which template?',
					initialValue: 'site',
					options: templates.map((t) => ({ value: t, label: t, hint: templateHints[t] })),
				}),
			)
		: 'site');
const example = values.example
	? true
	: values['no-example']
		? false
		: interactive
			? await ask(p.confirm({ message: 'Add example content?', initialValue: true }))
			: true;
const chosenFeatures: Feature[] =
	given ??
	(interactive
		? await ask(
				p.multiselect<Feature>({
					message: 'Anything else? (space selects, enter goes on)',
					required: false,
					options: features.map((f) => ({ value: f, label: f, hint: featureHints[f] })),
				}),
			)
		: []);
const install = values['no-install']
	? false
	: interactive
		? await ask(p.confirm({ message: `Install the packages with ${pm}?`, initialValue: true }))
		: true;
const git = values['no-git']
	? false
	: interactive
		? await ask(p.confirm({ message: 'Start a git repository?', initialValue: true }))
		: true;

const options: Options = {
	name,
	template: chosenTemplate,
	example,
	features: chosenFeatures,
	types: !values['no-types'],
	pm,
	version,
};
const files = scaffold(options);
mkdirSync(target, { recursive: true });
for (const [path, text] of Object.entries(files)) {
	const file = join(target, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
}
const shown = relative(process.cwd(), target) || '.';
const say = (message: string) => (interactive ? p.log.step(message) : console.log(message));
say(`Wrote ${Object.keys(files).length} files to ${shown}`);

/** Runs a command in the project, showing its output; false when it fails or can't start. */
function run(command: string, commandArgs: string[]): boolean {
	const options = { cwd: target, stdio: 'inherit' } as const;
	// on Windows the package managers are .cmd files, which need a shell; a shell splits arguments at spaces, so git,
	// whose commit message has them, runs without one
	const result =
		process.platform === 'win32' && command !== 'git'
			? spawnSync([command, ...commandArgs].join(' '), { ...options, shell: true })
			: spawnSync(command, commandArgs, options);
	return result.status === 0;
}

const warnings: string[] = [];
const script = (name: string): [string, string[]] => [pm, ['run', name]];
if (install) {
	say(`Installing with ${pm}…`);
	if (run(pm, ['install'])) {
		if (example) {
			say('Loading the example content…');
			if (!run(...script('seed')))
				warnings.push(`The example content did not load. Run "${pm} run seed" when you can.`);
		}
		if (options.types) {
			if (!run(...script('types'))) warnings.push(`The types were not written. Run "${pm} run types" when you can.`);
		}
	} else {
		warnings.push(`Installing failed. Run "${pm} install" in ${shown}${example ? `, then "${pm} run seed"` : ''}.`);
	}
}
if (git && !existsSync(join(target, '.git'))) {
	if (
		run('git', ['init', '--quiet']) &&
		run('git', ['add', '-A']) &&
		run('git', ['commit', '--quiet', '-m', 'Start a brace-cms project'])
	)
		say('Started a git repository');
	else warnings.push('Git could not make the first commit; the files are there.');
}

const next = [
	shown === '.' ? undefined : `cd ${shown.includes(' ') ? `"${shown}"` : shown}`,
	install ? undefined : `${pm} install`,
	!install && example ? `${pm} run seed` : undefined,
	`${pm} run dev`,
].filter(Boolean);
const text = `${warnings.map((w) => `Note: ${w}\n`).join('')}Next:\n${next.map((n) => `  ${n}`).join('\n')}\n\nThen open http://localhost:4000 and create the first admin account. Do it before anyone else\ncan reach the server: until then, whoever opens it first gets the account.`;
if (interactive) {
	p.note(text, 'Done');
	p.outro('Happy writing!');
} else console.log('\n' + text);
