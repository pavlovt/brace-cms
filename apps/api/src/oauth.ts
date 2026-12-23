// Sign in through a provider, for visitors. The admin users' side is in brace-auth; what is here is the visitors', which
// run through the API (whose address the provider is given) and hand the site a one-time code.
import { allow, handles, type Handler } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Get, Post } from 'hino';
import type { Config } from '@brace-cms/schema';
import { Hono, type Context } from 'hono';
import { hashToken } from './auth.ts';
import type { createOAuth } from 'brace-auth/hono';
import { appleClientSecret, type Identity, type OAuthClient } from 'brace-auth';
import type { createTokens } from './tokens.ts';
import type { createVisitors } from './visitors.ts';

export type { AuthProvider } from '@brace-cms/schema';
export { appleClientSecret, type Identity, type OAuthClient };

/** The routes of visitors signing in through a provider, to be mounted at /api/visitors. */
export function createVisitorOAuth(
	config: Config,
	{
		oauth,
		tokens,
		visitors,
	}: {
		oauth: ReturnType<typeof createOAuth>;
		tokens: ReturnType<typeof createTokens>;
		visitors: ReturnType<typeof createVisitors>;
	},
) {
	const providers = config.auth?.providers ?? {};
	const visitorRoutes = new Hono();
	/** The handlers of the routes, when a provider for visitors is set. */
	let made:
		| Record<
				'postOauthProviderStart' | 'getOauthProviderCallback' | 'postOauthProviderCallback' | 'postOauthExchange',
				Handler
		  >
		| undefined;
	const redirectUri = (name: string) => `${config.url}/api/visitors/oauth/${name}/callback`;

	// Visitors. The flow runs through the API, whose address the provider is given, and the site gets the visitor
	// back as a one-time code on its own page, to be traded for a session by the site's server. The code only works
	// with the binding that `start` gave, which the site keeps for the browser, so a link someone else started
	// can't sign a visitor in as them.
	if (visitors.enabled) {
		const allowedProviders = new Set(config.visitors?.providers ?? []);
		const returnOrigins = new Set(
			Object.values(config.visitors?.links ?? {}).map((t) => new URL(String(t).replace('{token}', 'x')).origin),
		);

		const postOauthProviderStart = handles('/oauth/:provider/start', async (c) => {
			const name = c.req.param('provider');
			if (!allowedProviders.has(name) || !providers[name] || !config.url) return c.json({ error: 'not_found' }, 404);
			const body: any = await c.req.json().catch(() => null);
			let returnTo: URL | undefined;
			try {
				returnTo = new URL(String(body?.return));
			} catch {
				// refused below
			}
			// only to the sites the config names, so this can't send anyone anywhere
			if (!returnTo || !returnOrigins.has(returnTo.origin))
				return c.json({ error: 'invalid', issues: { return: ['Must be a page of your site'] } }, 400);
			try {
				return c.json(
					await oauth.flows.begin(name, {
						audience: 'visitor',
						owner: null,
						returnTo: returnTo.href,
						redirectUri: redirectUri(name),
					}),
				);
			} catch (e) {
				console.error('brace-cms: sign-in through a provider could not be started:', e);
				return c.json({ error: 'oauth_unavailable' }, 502);
			}
		});

		const callback = async (c: Context, params: URLSearchParams) => {
			const name = c.req.param('provider') ?? '';
			const provider = providers[name];
			const state = params.get('state') ?? '';
			const flow = provider ? oauth.flows.take(state) : undefined;
			if (!flow || flow.audience !== 'visitor' || flow.provider !== name || !flow.return_to)
				return c.json({ error: 'oauth_failed' }, 400);
			const back = new URL(flow.return_to);
			const fail = (error: string) => {
				back.searchParams.set('error', error);
				return c.redirect(back.href, 303);
			};
			const callbackUrl = new URL(redirectUri(name));
			params.forEach((value, key) => callbackUrl.searchParams.set(key, value));
			let who: Identity;
			try {
				who = await oauth.client.complete(provider, {
					redirectUri: redirectUri(name),
					state,
					nonce: flow.nonce,
					verifier: flow.code_verifier,
					callbackUrl,
				});
			} catch (e) {
				console.error(`brace-cms: a visitor's sign-in through ${name} failed:`, e);
				return fail('oauth_failed');
			}
			const vouched = !!who.email && (who.emailVerified || (provider.type === 'microsoft' && !!provider.trustEmail));
			const id = visitors.signInWith(name, who, vouched);
			if (!id) return fail('no_account');
			back.searchParams.set('code', tokens.issue('exchange', 'visitor', id, who.email ?? '', flow.binding_hash));
			return c.redirect(back.href, 303);
		};
		const getOauthProviderCallback = handles('/oauth/:provider/callback', (c) =>
			callback(c, new URL(c.req.url).searchParams),
		);
		// Apple posts its answer
		const postOauthProviderCallback = handles('/oauth/:provider/callback', async (c) => {
			const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
			return callback(
				c,
				new URLSearchParams(Object.entries(form).filter((e): e is [string, string] => typeof e[1] === 'string')),
			);
		});

		const postOauthExchange = handles('/oauth/exchange', async (c) => {
			const body: any = await c.req.json().catch(() => null);
			const used = tokens.consume(body?.code, 'exchange');
			if (!used || used.subject !== 'visitor' || used.extra !== hashToken(String(body?.binding ?? '')))
				return c.json({ error: 'not_found' }, 404);
			const session = visitors.sessionFor(used.subject_id);
			return session ? c.json(session) : c.json({ error: 'not_found' }, 404);
		});

		visitorRoutes.post('/oauth/:provider/start', postOauthProviderStart);
		visitorRoutes.get('/oauth/:provider/callback', getOauthProviderCallback);
		visitorRoutes.post('/oauth/:provider/callback', postOauthProviderCallback);
		visitorRoutes.post('/oauth/exchange', postOauthExchange);
		made = { postOauthProviderStart, getOauthProviderCallback, postOauthProviderCallback, postOauthExchange };
	}

	return Object.assign(visitorRoutes, { handlers: made });
}

export const VISITOR_OAUTH = createToken<ReturnType<typeof createVisitorOAuth>>('visitor_oauth');

@Controller('api/visitors')
@UseGuards(allow('caller'))
export class VisitorOAuthController {
	// listed only when a provider for visitors is set
	private handlers = inject(VISITOR_OAUTH).handlers!;

	@Post('oauth/:provider/start')
	postOauthProviderStart(_: unknown, c: Context) {
		return this.handlers.postOauthProviderStart(c);
	}

	@Get('oauth/:provider/callback')
	getOauthProviderCallback(_: unknown, c: Context) {
		return this.handlers.getOauthProviderCallback(c);
	}

	@Post('oauth/:provider/callback')
	postOauthProviderCallback(_: unknown, c: Context) {
		return this.handlers.postOauthProviderCallback(c);
	}

	@Post('oauth/exchange')
	postOauthExchange(_: unknown, c: Context) {
		return this.handlers.postOauthExchange(c);
	}
}
