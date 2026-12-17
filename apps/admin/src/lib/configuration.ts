import type { Permissions } from '@brace-cms/schema';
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
];

/** The tabs a role may use; none means the section is hidden from it. */
export const tabsFor = (permissions: Permissions | null) =>
	permissions ? configurationTabs.filter((tab) => tab.allowed(permissions)) : [];
