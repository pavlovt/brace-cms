import type { HookKind, Permission } from '@brace-cms/schema';
import { apiOrError } from '#lib/server/api.js';
import type { PageServerLoad } from './$types';

export type ModuleInfo = {
	/** Null for the config's own hooks and endpoints. */
	name: string | null;
	label: string | null;
	description: string | null;
	permissions: Permission[] | null;
	allowedHosts: string[];
	hooks: {
		name: string;
		kind: HookKind;
		collections: string[];
		priority: number;
		timeout: number;
		onError: 'abort' | 'continue';
	}[];
	endpoints: { method: string; path: string; access: 'public' | 'rule' | 'signed-in' }[];
};

export const load: PageServerLoad = async () => ({ modules: await apiOrError<ModuleInfo[]>('/api/modules') });
