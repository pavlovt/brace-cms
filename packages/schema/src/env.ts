// Environment variables a config or a module declares, so a missing or malformed one stops the server at boot with a
// message that names it, instead of failing on the first request that needs it. The checking of values is in the API.
import type { Config } from './index.ts';

export const envTypes = ['string', 'number', 'boolean', 'url', 'port', 'email', 'json'] as const;
export type EnvType = (typeof envTypes)[number];

/** An environment variable the server, a plugin or your own code reads. See `Config.env`. */
export interface EnvVar {
	/** What the value must look like. Default: `string`, which any text is. */
	type?: EnvType;
	/** The server won't start without it. A variable that is set but empty counts as not set. Default: false. */
	required?: boolean;
	/** Its value is never shown, not in the admin, a report or an error. Default: false. */
	secret?: boolean;
	/** What it is for, shown next to its name. At most 500 characters. */
	description?: string;
}

export const envNamePattern = /^[A-Z_][A-Z0-9_]*$/;
/** The most variables a config, or a module, may declare. */
export const maxEnvVars = 200;
export const maxEnvDescription = 500;

const isPlain = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
};

/** Checks one `env` object, and records the explicit type of each variable in `types` (name -> where, type). */
function checkDeclarations(where: string, env: unknown, types: Map<string, { where: string; type: EnvType }>) {
	if (env === undefined) return;
	const prefix = where ? `${where}: ` : '';
	if (!isPlain(env))
		throw new Error(`${prefix}env must be an object of variables, such as { API_KEY: { required: true } }`);
	// own keys only, and the name pattern turns away `__proto__` and `constructor`
	const names = Object.keys(env);
	if (names.length > maxEnvVars) throw new Error(`${prefix}env has ${names.length} variables; at most ${maxEnvVars}`);
	for (const name of names) {
		if (!envNamePattern.test(name))
			throw new Error(`${prefix}env.${name}: a name is capital letters, digits and _, not starting with a digit`);
		const declaration = env[name];
		if (!isPlain(declaration)) throw new Error(`${prefix}env.${name} must be an object, such as { required: true }`);
		for (const key of Object.keys(declaration)) {
			if (!['type', 'required', 'secret', 'description'].includes(key))
				throw new Error(`${prefix}env.${name}: unknown option "${key}"; use type, required, secret, description`);
		}
		const { type, required, secret, description } = declaration;
		if (type !== undefined && !envTypes.includes(type as EnvType))
			throw new Error(`${prefix}env.${name}.type must be one of ${envTypes.join(', ')}`);
		if (required !== undefined && typeof required !== 'boolean')
			throw new Error(`${prefix}env.${name}.required must be true or false`);
		if (secret !== undefined && typeof secret !== 'boolean')
			throw new Error(`${prefix}env.${name}.secret must be true or false`);
		if (description !== undefined && (typeof description !== 'string' || description.length > maxEnvDescription))
			throw new Error(`${prefix}env.${name}.description must be text of at most ${maxEnvDescription} characters`);
		if (type === undefined) continue;
		const earlier = types.get(name);
		if (earlier && earlier.type !== type)
			throw new Error(
				`${prefix}env.${name} is ${type}, but ${earlier.where} declares it as ${earlier.type}; a variable has one type`,
			);
		if (!earlier) types.set(name, { where: where || 'the config', type: type as EnvType });
	}
}

/** Checks `Config.env` and every module's `env`. Throws on the first problem found. */
export function checkEnvDeclarations(config: Pick<Config, 'env' | 'modules'>) {
	const types = new Map<string, { where: string; type: EnvType }>();
	checkDeclarations('', config.env, types);
	for (const module of config.modules ?? []) checkDeclarations(`module "${module.name}"`, module.env, types);
}
