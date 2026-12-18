// The model a site brings for the AI help in the admin: a cloud provider with the operator's key, or a local one
// (Ollama, LM Studio, vLLM). The key is never in the config: it names the environment variable that holds it.
import { envNamePattern } from './env.ts';
import { builtInRoles, type Config } from './index.ts';

export const aiProviders = ['openai-compatible', 'anthropic'] as const;
export type AiProvider = (typeof aiProviders)[number];

/** Requests per user. `perMinute` is 1 to 1000, `perDay` 1 to 10000. */
export interface AiLimits {
	perMinute?: number;
	perDay?: number;
}

/**
 * The model the admin's AI help asks. Without it, the AI buttons are hidden and the AI endpoints answer 404.
 * - `provider`: `openai-compatible` (OpenAI's `/chat/completions`, also Ollama, LM Studio, vLLM, OpenRouter) or
 *   `anthropic` (`/v1/messages`).
 * - `model`: the provider's name for it, such as `gpt-4o-mini`, `claude-haiku-4-5` or `llama3.1`.
 * - `baseUrl`: where the provider's API is, for a local model or another host, such as `http://localhost:11434/v1`.
 *   Default: `https://api.openai.com/v1` or `https://api.anthropic.com`. Being set by you, it may be a private address.
 * - `apiKeyEnv`: the environment variable that holds the key. Default: `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`;
 *   with a `baseUrl`, no key is sent unless this names one.
 * - `roles`: the roles that may use it. Default: admin and editor. API keys never can.
 * - `limits`: requests per user. Default: 10 a minute, 200 a day. Admins can change them in the admin.
 * - `timeout`: milliseconds to wait for an answer, 1000 to 120000. Default: 30000.
 */
export interface AiConfig {
	provider: AiProvider;
	model: string;
	baseUrl?: string;
	apiKeyEnv?: string;
	roles?: string[];
	limits?: AiLimits;
	timeout?: number;
}

/** What a limit may be set to, in the config, the admin's settings and per user. */
export const aiLimitBounds = { perMinute: { min: 1, max: 1000 }, perDay: { min: 1, max: 10_000 } } as const;
/** The limits when nothing sets them. */
export const defaultAiLimits = { perMinute: 10, perDay: 200 } as const;
/** The roles that may use the AI help when `ai.roles` doesn't say. */
export const defaultAiRoles = ['admin', 'editor'] as const;
export const defaultAiTimeout = 30_000;
const timeoutBounds = { min: 1000, max: 120_000 };

/** The environment variable the key is read from, or none: a `baseUrl` without `apiKeyEnv` sends no key. */
export function aiKeyEnv(ai: AiConfig): string | undefined {
	if (ai.apiKeyEnv) return ai.apiKeyEnv;
	if (ai.baseUrl) return undefined;
	return ai.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
}

/** What is wrong with a limit, or undefined when it is a whole number within its bounds. */
export function aiLimitProblem(name: keyof AiLimits, value: unknown): string | undefined {
	const { min, max } = aiLimitBounds[name];
	return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
		? undefined
		: `must be a whole number from ${min} to ${max}`;
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a key may travel to this address: https, or http to a loopback or private-network host. */
function keySafeUrl(u: URL): boolean {
	if (u.protocol === 'https:') return true;
	const host = u.hostname.toLowerCase();
	if (host === 'localhost' || host === '[::1]' || host.endsWith('.local') || host.endsWith('.internal')) return true;
	const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
	if (ip) {
		const [a, b] = [Number(ip[1]), Number(ip[2])];
		return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
	}
	// a name without a dot is one of the local network (an IPv6 address has colons)
	return !host.includes('.') && !host.includes(':');
}

/** Checks `Config.ai`. Throws on the first problem found. */
export function checkAi(config: Pick<Config, 'ai' | 'roles'>) {
	const ai = config.ai as unknown;
	if (ai === undefined) return;
	if (!isPlain(ai)) throw new Error('ai must be an object, such as { provider: "anthropic", model: "..." }');
	const known = ['provider', 'model', 'baseUrl', 'apiKeyEnv', 'roles', 'limits', 'timeout'];
	for (const key of Object.keys(ai)) {
		// `apiKey` would put the key in the config, which goes into git
		if (!known.includes(key)) throw new Error(`ai: unknown option "${key}"; use ${known.join(', ')}`);
	}
	if (!(aiProviders as readonly unknown[]).includes(ai.provider))
		throw new Error(`ai.provider must be ${aiProviders.join(' or ')}`);
	if (typeof ai.model !== 'string' || !ai.model.trim() || ai.model.length > 200)
		throw new Error('ai.model must be the name of the model, such as gpt-4o-mini');
	if (ai.baseUrl !== undefined) {
		let u: URL | undefined;
		try {
			u = new URL(String(ai.baseUrl));
		} catch {
			// reported below
		}
		if (
			typeof ai.baseUrl !== 'string' ||
			!u ||
			!/^https?:$/.test(u.protocol) ||
			u.username ||
			u.password ||
			u.search ||
			u.hash
		)
			throw new Error(
				'ai.baseUrl must be an http or https address without a password, query or #, such as http://localhost:11434/v1',
			);
	}
	if (ai.apiKeyEnv !== undefined && (typeof ai.apiKeyEnv !== 'string' || !envNamePattern.test(ai.apiKeyEnv)))
		throw new Error('ai.apiKeyEnv must be the name of an environment variable, such as OPENAI_API_KEY, not the key');
	// the key goes in a header: in clear text over http, only where nobody on the way can read it
	if (typeof ai.baseUrl === 'string' && aiKeyEnv(ai as unknown as AiConfig) && !keySafeUrl(new URL(ai.baseUrl)))
		throw new Error(
			'ai.baseUrl sends the key of ai.apiKeyEnv, so it must be https, or http to this machine or a private network (localhost, 10.x, 172.16-31.x, 192.168.x, .local, .internal, a name without a dot)',
		);
	if (ai.roles !== undefined) {
		if (!Array.isArray(ai.roles) || !ai.roles.length) throw new Error('ai.roles must list at least one role');
		const roles = [...builtInRoles, ...Object.keys(config.roles ?? {})] as string[];
		for (const role of ai.roles)
			if (typeof role !== 'string' || !roles.includes(role)) throw new Error(`ai.roles: "${role}" is not a role`);
	}
	if (ai.limits !== undefined) {
		if (!isPlain(ai.limits)) throw new Error('ai.limits must be an object, such as { perMinute: 10, perDay: 200 }');
		for (const [name, value] of Object.entries(ai.limits)) {
			if (name !== 'perMinute' && name !== 'perDay')
				throw new Error(`ai.limits: unknown limit "${name}"; use perMinute, perDay`);
			const problem = aiLimitProblem(name, value);
			if (problem) throw new Error(`ai.limits.${name} ${problem}`);
		}
	}
	const timeout = ai.timeout;
	if (
		timeout !== undefined &&
		(!Number.isInteger(timeout) || (timeout as number) < timeoutBounds.min || (timeout as number) > timeoutBounds.max)
	)
		throw new Error(
			`ai.timeout must be a whole number of milliseconds from ${timeoutBounds.min} to ${timeoutBounds.max}`,
		);
}
