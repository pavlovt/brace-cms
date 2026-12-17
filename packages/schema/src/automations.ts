// Automations: one trigger, conditions, then a straight list of actions, as plain JSON, so the same
// one can be written in cms.config.ts, made in the admin, or exported. Checked here for both.
import {
	builtInRoles,
	kindOf,
	kindOps,
	type Collection,
	type Config,
	type Field,
	type FilterKind,
	type Operator,
} from './index.ts';

export const automationEvents = [
	'entry.created',
	'entry.updated',
	'entry.published',
	'entry.unpublished',
	'entry.deleted',
	'stage.changed',
	'release.published',
	'form.submitted',
	'schedule',
	'manual',
] as const;
export type AutomationEvent = (typeof automationEvents)[number];

export type AutomationAction =
	/** `to` takes addresses and `role:<name>`, which is everyone with that role. */
	| { email: { to: string | string[]; subject: string; text: string } }
	/** `body` is sent as JSON; by default it is what happened. */
	| { webhook: { url: string; body?: unknown } }
	| { set: Record<string, unknown> }
	| { publish: true }
	| { unpublish: true }
	| { stage: string }
	| { create: { collection: string; data: Record<string, unknown> } }
	/**
	 * Purges the CDN's cached reads (needs `cache.purge` in the config, and a role with `cache`). `tags` may have
	 * `{{placeholders}}`, and are checked again once filled in. `collections` stands for each one's
	 * `collection:<slug>` and `list:<slug>` tags.
	 */
	| { purge: { tags?: string[]; collections?: string[] } };

export interface Automation {
	/** Unique among the automations of the config. */
	name: string;
	enabled?: boolean;
	/** The role the actions run as. */
	as: string;
	/** Whether changes it makes may start other automations. Default: false. */
	chain?: boolean;
	on: {
		event: AutomationEvent;
		/** For entry events, `stage.changed` and `manual`. */
		collection?: string;
		/** For `form.submitted`. */
		form?: string;
		/** For `schedule`. Weeks start on Monday. */
		every?: 'hour' | 'day' | 'week';
		/** The time of day of a daily or weekly schedule, `HH:MM` in UTC. Default: 00:00. */
		at?: string;
	};
	/** Conditions on the entry's or the submission's fields, as in `where`: `{ price: { gt: 10 } }`. All must hold. */
	if?: Record<string, Partial<Record<Operator, unknown>>>;
	/** Only when one of these fields changed. */
	changed?: string[];
	/** Only when someone with one of these roles made the change. */
	roles?: string[];
	/** Only in these sites. */
	sites?: string[];
	do: AutomationAction[];
}

/** Where automations may send: hosts as in a module's `allowedHosts`, and addresses or `*@domain`. */
export interface AutomationTargets {
	hosts?: string[];
	emails?: string[];
}

export const hostAllowed = (url: string, hosts: string[] = []) => {
	if (!URL.canParse(url)) return false;
	const { hostname, protocol } = new URL(url);
	return (
		(protocol === 'https:' || protocol === 'http:') &&
		hosts.some((host) => (host.startsWith('*.') ? hostname.endsWith(host.slice(1)) : hostname === host))
	);
};

export const emailAllowed = (address: string, emails: string[] = []) => {
	const lower = address.toLowerCase();
	if (!/^[^\s@<>",;]+@[^\s@<>",;]+$/.test(lower)) return false;
	return emails.some((entry) =>
		entry.startsWith('*@') ? lower.endsWith(entry.slice(1).toLowerCase()) : lower === entry.toLowerCase(),
	);
};

const entryEvents: AutomationEvent[] = [
	'entry.created',
	'entry.updated',
	'entry.published',
	'entry.unpublished',
	'entry.deleted',
	'stage.changed',
	'manual',
];
/** The triggers after which there is an entry the actions can change. */
const changeable: AutomationEvent[] = entryEvents.filter((e) => e !== 'entry.deleted');
const changeEvents: AutomationEvent[] = ['entry.updated', 'entry.published', 'stage.changed'];

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

/** What a CDN may be told to purge by, as in the API's `cache.ts`: a tag is a header token. */
const purgeTag = /^[A-Za-z0-9:_.\-]{1,200}$/;
const maxPurgeTags = 100;

/** What the conditions can be about, besides the fields. */
function systemFields(collection: Collection): Record<string, FilterKind> {
	return { id: 'id', status: 'select', ...(collection.workflow ? { stage: 'select' as const } : {}) };
}

const valueFits = (kind: FilterKind, op: Operator, value: unknown): boolean => {
	if (op === 'exists') return typeof value === 'boolean';
	if (op === 'in' || op === 'nin') return Array.isArray(value) && value.every((one) => valueFits(kind, 'eq', one));
	if (kind === 'number') return typeof value === 'number';
	if (kind === 'boolean') return typeof value === 'boolean';
	return typeof value === 'string';
};

/** What is wrong with an automation, as messages; none when it can run. The input may be anything. */
export function checkAutomation(input: unknown, config: Config): string[] {
	const issues: string[] = [];
	const fail = (message: string) => void issues.push(message);
	if (!isObject(input)) return ['an automation is a JSON object'];
	const known = ['name', 'enabled', 'as', 'chain', 'on', 'if', 'changed', 'roles', 'sites', 'do'];
	for (const key of Object.keys(input)) if (!known.includes(key)) fail(`unknown key "${key}"`);
	const roleNames = new Set<string>([...builtInRoles, ...Object.keys(config.roles ?? {})]);
	if (!isText(input.name)) fail('name is missing');
	if (!roleNames.has(input.as as string)) fail('as must name a role, which the actions run as');
	for (const key of ['enabled', 'chain'])
		if (input[key] !== undefined && typeof input[key] !== 'boolean') fail(`${key} must be true or false`);

	const on = isObject(input.on) ? input.on : {};
	const event = on.event as AutomationEvent;
	if (!automationEvents.includes(event)) return [...issues, `on.event must be one of: ${automationEvents.join(', ')}`];
	const collection = config.collections.find((c) => c.slug === on.collection);
	const form = config.forms?.find((f) => f.slug === on.form);
	if (entryEvents.includes(event) && !collection) fail('on.collection must name a collection');
	if (event === 'stage.changed' && collection && !collection.workflow)
		fail(`collection "${collection.slug}" has no workflow`);
	if (event === 'form.submitted' && !form) fail('on.form must name a form');
	if (event === 'schedule') {
		if (!['hour', 'day', 'week'].includes(on.every as string)) fail('on.every must be hour, day or week');
		if (on.at !== undefined && (on.every === 'hour' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(on.at)))) {
			fail('on.at is the time of a daily or weekly schedule, as HH:MM');
		}
	}

	const fields: Field[] | undefined = entryEvents.includes(event)
		? collection?.fields
		: event === 'form.submitted'
			? form?.fields
			: undefined;
	if (input.if !== undefined) {
		if (!isObject(input.if) || !fields) fail('if needs an entry or a submission, and names its fields');
		else {
			const system = collection && entryEvents.includes(event) ? systemFields(collection) : {};
			for (const [name, condition] of Object.entries(input.if)) {
				const field = fields.find((f) => f.name === name);
				const kind = field ? kindOf(field) : Object.hasOwn(system, name) ? system[name] : undefined;
				if (!kind) fail(`if: there is no field "${name}"`);
				else if (!isObject(condition)) fail(`if.${name} must be an object such as { "eq": … }`);
				else {
					for (const [op, value] of Object.entries(condition)) {
						if (!kindOps[kind].includes(op as Operator)) fail(`if.${name}: use ${kindOps[kind].join(', ')}`);
						else if (!valueFits(kind, op as Operator, value)) fail(`if.${name}.${op} has a value of the wrong type`);
					}
				}
			}
		}
	}
	if (input.changed !== undefined) {
		if (!changeEvents.includes(event)) fail(`changed works with ${changeEvents.join(', ')}`);
		else if (!isList(input.changed) || input.changed.some((name) => !fields?.some((f) => f.name === name)))
			fail('changed must list fields');
	}
	if (input.roles !== undefined && !(isList(input.roles) && input.roles.every((r) => roleNames.has(r))))
		fail('roles must list roles');
	if (
		input.sites !== undefined &&
		!(isList(input.sites) && input.sites.every((s) => config.sites?.some((site) => site.name === s)))
	) {
		fail('sites must list sites of the config');
	}

	if (!Array.isArray(input.do) || input.do.length === 0) return [...issues, 'do must list at least one action'];
	for (const [i, action] of input.do.entries()) {
		const at = `do[${i}]`;
		const keys = isObject(action) ? Object.keys(action) : [];
		if (keys.length !== 1) {
			fail(`${at} must be one action: email, webhook, set, publish, unpublish, stage, create or purge`);
			continue;
		}
		const [kind] = keys;
		const value = (action as Record<string, unknown>)[kind];
		if (['set', 'publish', 'unpublish', 'stage'].includes(kind) && !changeable.includes(event)) {
			fail(`${at}: ${kind} needs an entry, which "${event}" doesn't give`);
			continue;
		}
		if (kind === 'email') {
			const email = isObject(value) ? value : {};
			const to = [email.to].flat();
			if (!config.email) fail(`${at}: email needs email in the config`);
			if (!to.length || !to.every(isText)) fail(`${at}: email.to is missing`);
			for (const one of to.filter(isText)) {
				if (one.startsWith('role:')) {
					if (!roleNames.has(one.slice(5))) fail(`${at}: there is no role "${one.slice(5)}"`);
				} else if (!emailAllowed(one, config.automationTargets?.emails))
					fail(`${at}: "${one}" is not in automationTargets.emails of the config`);
			}
			if (!isText(email.subject) || !isText(email.text)) fail(`${at}: email needs a subject and a text`);
		} else if (kind === 'webhook') {
			const url = isObject(value) ? value.url : undefined;
			if (!isText(url) || url.includes('{{') || !hostAllowed(url, config.automationTargets?.hosts)) {
				fail(`${at}: the host of webhook.url is not in automationTargets.hosts of the config`);
			}
		} else if (kind === 'set') {
			if (!isObject(value) || Object.keys(value).some((name) => !collection?.fields.some((f) => f.name === name))) {
				fail(`${at}: set takes fields of the collection`);
			}
		} else if (kind === 'publish' || kind === 'unpublish') {
			if (value !== true) fail(`${at}: write { "${kind}": true }`);
		} else if (kind === 'stage') {
			if (!collection?.workflow?.stages.some((s) => s.name === value))
				fail(`${at}: stage must name a stage of the collection's workflow`);
		} else if (kind === 'create') {
			const create = isObject(value) ? value : {};
			const target = config.collections.find((c) => c.slug === create.collection);
			if (!target) fail(`${at}: create.collection must name a collection`);
			else if (
				!isObject(create.data) ||
				Object.keys(create.data).some((name) => !target.fields.some((f) => f.name === name))
			) {
				fail(`${at}: create.data takes fields of "${target.slug}"`);
			}
		} else if (kind === 'purge') {
			const purge = isObject(value) ? value : {};
			const { tags, collections } = purge;
			const count = (list: unknown) => (Array.isArray(list) ? list.length : list === undefined ? 0 : 1);
			for (const key of Object.keys(purge)) {
				if (key !== 'tags' && key !== 'collections') fail(`${at}: purge has no key "${key}"`);
			}
			if (!config.cache?.purge) fail(`${at}: purge needs cache.purge in the config`);
			if (!count(tags) && !count(collections)) fail(`${at}: purge needs tags or collections`);
			if (tags !== undefined && !isList(tags)) fail(`${at}: purge.tags must be a list of tags`);
			else if (isList(tags)) {
				if (tags.length > maxPurgeTags) fail(`${at}: purge.tags takes at most ${maxPurgeTags} tags`);
				for (const tag of tags) {
					// a placeholder is checked again once it is filled in, when the action runs
					if (!purgeTag.test(tag.replace(/\{\{\s*[\w.-]+\s*\}\}/g, 'x')))
						fail(`${at}: "${tag.slice(0, 40)}" is not a cache tag (letters, digits and : _ . -, up to 200)`);
				}
			}
			if (collections !== undefined && !isList(collections))
				fail(`${at}: purge.collections must be a list of collections`);
			else if (isList(collections)) {
				const slugs = new Set(config.collections.map((c) => c.slug));
				for (const slug of collections) {
					if (!slugs.has(slug)) fail(`${at}: purge.collections: there is no collection "${slug}"`);
				}
			}
		} else fail(`${at}: unknown action "${kind}"`);
	}
	return issues;
}
