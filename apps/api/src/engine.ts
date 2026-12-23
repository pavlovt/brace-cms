// The two ways the API's routes are wired, for the time of the move from plain Hono to Hino (docs/hino-plan.md).
// A module has one set of handlers. With `hono` its own small router is mounted, behind middleware by path; with
// `hino` a controller calls the same handlers, behind guards. Hino registers onto the same Hono app.
import type { Context, Env, Hono, MiddlewareHandler, Next } from 'hono';
import type { BlankEnv } from 'hono/types';
import { HTTPException } from 'hono/http-exception';
import {
	type App,
	type CanActivate,
	type Class,
	createApp,
	createToken,
	type ErrorMapper,
	type ExecutionContext,
	type GuardFunction,
	Injectable,
	inject,
	type Middleware,
	type Provider,
	type Token,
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

/**
 * The access rules a controller may name, each the middleware that guards the same routes with plain Hono.
 * A map, so that a name is never a key of a plain object.
 */
export type AccessRules = Map<string, MiddlewareHandler<any>>;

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

/** A rule that no one gave stops the boot: a guard without its rule would let everyone through or no one. */
const ruleOf = (rules: AccessRules, name: string) => {
	const rule = rules.get(name);
	if (!rule) throw new Error(`brace-cms: no access rule "${name}" for a controller that names it`);
	return rule;
};

const guards = new Map<string, Class<CanActivate>>();

/** The guard for a rule, for `@UseGuards()`. The rule itself is the app's, so the guard asks for it. */
export const allow = (name: string): Class<CanActivate> => {
	let guard = guards.get(name);
	if (!guard) {
		@Injectable()
		class AccessGuard implements CanActivate {
			private check = guardOf(ruleOf(inject(ACCESS), name));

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
export const bootHino = (
	hono: Hono<any>,
	controllers: Class[],
	providers: Provider[],
	/** The errors a module answers itself, asked before the app's own answer for any error. */
	mappers: ErrorMapper[] = [],
): Promise<App> =>
	createApp({
		hono,
		controllers,
		providers,
		// what the API logs, it logs itself, as with plain Hono
		logger: false,
		requireGuards: true,
		// a handler answers with what it made; the API has no response schemas
		validateResponses: false,
		mapError: [...mappers, mapError],
		renderProblem,
	});

/**
 * A handler of a route, named so that both engines can call it. The path is only for the types: it gives
 * `c.req.param()` the names the route has.
 */
export const handles = <P extends string, E extends Env = BlankEnv>(
	_path: P,
	handler: (c: Context<E, P>) => Response | Promise<Response>,
): Handler => handler as Handler;

/**
 * Middleware in front of one handler, as one handler: what `routes.post(path, limit, handler)` runs. The
 * middleware may answer in place of the handler, or change the answer after it.
 */
export const chain = (...parts: [...MiddlewareHandler<any>[], Handler]): Handler => {
	const handler = parts[parts.length - 1] as Handler;
	const middleware = parts.slice(0, -1) as MiddlewareHandler<any>[];
	return async (c) => {
		let failed: Error | undefined;
		const run = async (index: number): Promise<void> => {
			const next = middleware[index];
			try {
				const answer = next ? await next(c, () => run(index + 1)) : await handler(c);
				if (answer instanceof Response) c.res = answer;
			} catch (error) {
				// as Hono does: the middleware in front sees the error on the context and may answer for it
				if (!(error instanceof Error)) throw error;
				c.error = error;
				failed = error;
			}
		};
		await run(0);
		if (failed && !c.finalized) throw failed;
		return c.res;
	};
};

/**
 * A module's own middleware as a guard, for a rule that needs what the module knows. It runs after the
 * guards listed before it, as the middleware of a router runs after the middleware in front of the router.
 */
export const allowBy = <T>(token: Token<T>, pick: (module: T) => MiddlewareHandler<any>): Class<CanActivate> => {
	@Injectable()
	class ModuleGuard implements CanActivate {
		private check = guardOf(pick(inject(token)));

		canActivate(context: ExecutionContext) {
			return this.check(context);
		}
	}
	return ModuleGuard;
};

const passing = new Map<Token<MiddlewareHandler<any>>, Class<Middleware>>();

/** A middleware of the app in front of a controller's routes, for `@Use()`: the controller names its token. */
export const through = (token: Token<MiddlewareHandler<any>>): Class<Middleware> => {
	let made = passing.get(token);
	if (!made) {
		@Injectable()
		class Through implements Middleware {
			private run = inject(token);

			use(c: Context, next: Next) {
				return this.run(c, next) as Promise<Response | undefined>;
			}
		}
		made = Through;
		passing.set(token, made);
	}
	return made;
};
