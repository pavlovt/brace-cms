import { actions, builtInRoles, type Action, type Allowance, type Config, type Permissions } from '@brace-cms/schema';

/** The part of an entry's row a check needs. */
export type Owned = { created_by: string | null; published: string | null };

const all = (value: Allowance) => Object.fromEntries(actions.map((a) => [a, value])) as Record<Action, Allowance>;

export function createRoles(config: Config) {
	const slugs = config.collections.map((c) => c.slug);
	const each = (make: (slug: string) => Record<Action, Allowance>) =>
		Object.fromEntries(slugs.map((s) => [s, make(s)]));

	const build = (role: string): Permissions => {
		if (role === 'admin' || role === 'editor') {
			return {
				collections: each(() => all(true)),
				media: true,
				releases: true,
				forms: true,
				cache: role === 'admin',
				admin: role === 'admin',
				sites: null,
			};
		}
		if (role === 'author') {
			return {
				collections: each(() => ({ read: true, create: true, update: 'own', delete: 'own', publish: false })),
				media: true,
				releases: false,
				forms: false,
				cache: false,
				admin: false,
				sites: null,
			};
		}
		// a role that is no longer in the config may do nothing until it is changed
		const custom = config.roles?.[role];
		const collections = each((slug) => {
			const listed = custom?.collections[slug] ?? [];
			const perms = all(false);
			for (const action of listed) perms[action] = true;
			if (listed.length) perms.read = true;
			return perms;
		});
		const sites = custom?.sites ?? null;
		return {
			collections,
			media: custom?.media ?? false,
			// a release can hold entries of any site, so a role limited to some sites can't use them
			releases: sites === null && slugs.every((s) => collections[s].publish === true),
			forms: custom?.forms ?? false,
			cache: custom?.cache ?? false,
			admin: false,
			sites,
		};
	};

	const names = [...builtInRoles, ...Object.keys(config.roles ?? {})];
	const cache = new Map(names.map((name) => [name, build(name)]));

	return {
		/** The built-in roles first, then the config's, with the config's labels. */
		list: names.map((name) => ({ name, label: config.roles?.[name]?.label ?? null, builtIn: !config.roles?.[name] })),
		exists: (role: string) => cache.has(role),
		/** Whether a role works in a site; a role without a site list works in all of them. */
		mayUseSite: (role: string, site: string | null) => {
			const sites = (cache.get(role) ?? build(role)).sites;
			return sites === null || (site !== null && sites.includes(site));
		},
		of: (role: string) => cache.get(role) ?? build(role),
	};
}

/** Whether `userId` with these permissions may do `action` in a collection, to this entry if one is given. */
export function allows(perms: Permissions, userId: string, collection: string, action: Action, row?: Owned): boolean {
	const allowance = perms.collections[collection]?.[action] ?? false;
	if (allowance !== 'own') return allowance;
	if (!row) return false;
	return row.created_by === userId && (action !== 'delete' || row.published === null);
}
