import { apiOrError } from '#lib/server/api.js';
import type { PageServerLoad } from './$types';

/** A variable the server knows, as `GET /api/configuration/environment` describes it. Never holds a secret's value. */
export type EnvironmentVariable = {
	name: string;
	source: string;
	type: string;
	required: boolean;
	secret: boolean;
	description?: string;
	set: boolean;
	valid: boolean;
	problem?: string;
	value?: string;
};

export type EnvironmentState = {
	version: string | null;
	nodeEnv: string | null;
	variables: EnvironmentVariable[];
	config: { path: string; secret: boolean; set: boolean }[];
	settings: { flags?: Record<string, unknown> };
};

export const load: PageServerLoad = async () => ({
	environment: await apiOrError<EnvironmentState>('/api/configuration/environment'),
});
