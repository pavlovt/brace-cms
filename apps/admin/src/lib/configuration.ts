import { flagsSlug, type Permissions } from '@brace-cms/schema';
import { m } from '#lib/paraglide/messages.js';

/** A tab of the Configuration section, at `/configuration/<slug>`. */
export type ConfigurationTab = {
	slug: string;
	label: () => string;
	/** Whom it is for: the tab is hidden, and its route refused, for everyone else. */
	allowed: (permissions: Permissions) => boolean;
};

/** Every tab, in order. Another tab is one entry here, plus its route under `routes/configuration/<slug>/`. */
export const configurationTabs: ConfigurationTab[] = [
	{ slug: 'cache', label: () => m.configuration_cache(), allowed: (permissions) => permissions.cache },
	{
		slug: 'flags',
		label: () => m.configuration_flags(),
		// whoever may read the flags collection, which exists only when the config has `flags`; changing is checked on the page
		allowed: (permissions) => Boolean(permissions.collections[flagsSlug]?.read),
	},
	// the state of the server, which the API gives admins only
	{ slug: 'environment', label: () => m.configuration_environment(), allowed: (permissions) => permissions.admin },
];

/** The tabs a role may use; none means the section is hidden from it. */
export const tabsFor = (permissions: Permissions | null) =>
	permissions ? configurationTabs.filter((tab) => tab.allowed(permissions)) : [];
