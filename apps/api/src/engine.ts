// The two ways the API's routes are wired, for the time of the move from plain Hono to Hino (docs/hino-plan.md).
// A module has one set of handlers. With `hono` its own small router is mounted, behind middleware by path; with
// `hino` a controller calls the same handlers, behind guards. Hino registers onto the same Hono app.
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
	type App,
	type CanActivate,
	type Class,
	createApp,
	createToken,
	type ExecutionContext,
	type GuardFunction,
	Injectable,
	inject,
	type Provider,
	ValidationException,
} from 'hino';

export type Engine = 'hono' | 'hino';

const engines = new Set<string>(['hono', 'hino']);

/** The engine asked for: the option, then $CMS_ENGINE, then plain Hono. An unknown name stops the boot. */
export const engineOf = (asked: string | undefined, env: Record<string, string | undefined>): Engine => {
	const name = asked ?? env.CMS_ENGINE ?? process.env.CMS_ENGINE ?? 'hono';
	if (!engines.has(name)) throw new Error(`brace-cms: unknown engine "${name}". Use "hono" or "hino".`);
	return name as Engine;
};

/** A handler as both engines call it: the Hono context in, the answer out. */
export type Handler = (c: Context<any>) => Response | Promise<Response>;

/** The access rules a controller may name. Each is the middleware that guards the same paths with plain Hono. */
export type AccessRule = 'caller' | 'admins' | 'publishers' | 'formReaders' | 'automationUsers' | 'environmentReaders';

export type AccessRules = Record<AccessRule, MiddlewareHandler<any>>;

export const ACCESS = createToken<AccessRules>('access');

/**
 * A middleware that lets a request through or answers it, as a guard: the answer of a refusal is sent as it
 * is, so a rule reads the same with both engines.
 */
export const guardOf = (rule: MiddlewareHandler<any>): GuardFunction => {
	return async (context: ExecutionContext) => {
		let passed = false;
		const answer = await rule(context.c, async () => {
			passed = true;
		});
		if (passed) return true;
		if (answer instanceof Response) throw new HTTPException(answer.status as 403, { res: answer });
		return false;
	};
};

const guards = new Map<AccessRule, Class<CanActivate>>();

/** The guard for a rule, for `@UseGuards()`. The rule itself is the app's, so the guard asks for it. */
export const allow = (name: AccessRule): Class<CanActivate> => {
	let guard = guards.get(name);
	if (!guard) {
		@Injectable()
		class AccessGuard implements CanActivate {
			private check = guardOf(inject(ACCESS)[name]);

			canActivate(context: ExecutionContext) {
				return this.check(context);
			}
		}
		Object.defineProperty(AccessGuard, 'name', { value: `allow(${name})` });
		guard = AccessGuard;
		guards.set(name, guard);
	}
	return guard;
};

/** The codes of the errors Hino answers itself, in the shape the API has: `{ error: 'not_found' }`. */
const codes = new Map<number, string>([
	[400, 'invalid'],
	[401, 'unauthorized'],
	[403, 'forbidden'],
	[404, 'not_found'],
	[405, 'method_not_allowed'],
	[413, 'too_large'],
	[415, 'unsupported_media_type'],
	[429, 'too_many_attempts'],
]);

const renderProblem = (problem: { status: number }, c: Context, error: unknown): Response => {
	const body: Record<string, unknown> = { error: codes.get(problem.status) ?? 'internal' };
	if (error instanceof ValidationException) {
		// as `v.flatten(issues).nested` gives them: the messages of each field, by its path
		const issues = new Map<string, string[]>();
		for (const issue of error.issues) {
			const messages = issues.get(issue.path) ?? [];
			messages.push(issue.message);
			issues.set(issue.path, messages);
		}
		body.issues = Object.fromEntries(issues);
	}
	return c.json(body, problem.status as 400);
};

/** What a thrown error becomes, as `app.onError` answers it with plain Hono. */
const mapError = (error: unknown, c: Context): Response => {
	if (error instanceof SyntaxError) return c.json({ error: 'invalid_json' }, 400);
	console.error(error);
	return c.json({ error: 'internal' }, 500);
};

/**
 * Hino on the app that has the middleware and the routes that are not controllers yet. Every controller
 * route needs a guard or `@Public()`, or the boot fails.
 */
export const bootHino = (hono: Hono<any>, controllers: Class[], providers: Provider[]): Promise<App> =>
	createApp({
		hono,
		controllers,
		providers,
		// what the API logs, it logs itself, as with plain Hono
		logger: false,
		requireGuards: true,
		// a handler answers with what it made; the API has no response schemas
		validateResponses: false,
		mapError,
		renderProblem,
	});
