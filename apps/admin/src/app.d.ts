// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			/** The API session token from the cookie, if any. */
			token: string | null;
			user: { id: string; email: string; role: string } | null;
			/** Signed in by `auth.resolveUser`, so there is no account to manage or session to end here. */
			outside: boolean;
			/** An admin requires two-factor login and the user hasn't turned it on yet. */
			twoFactorSetup: boolean;
			/** What the user's role may do; null when no one is logged in. */
			permissions: import('@brace-cms/schema').Permissions | null;
			/** The sites the user works in; empty unless the config has `sites`. */
			sites: { name: string; label: string | null }[];
			/** The site being edited: the cookie's, if the user may use it, else the first one; null without `sites`. */
			site: string | null;
			/** Set when the API couldn't be reached while checking the session. */
			apiError: string | null;
			/** The admin may change the content model: only under `brace-cms dev`. */
			builder: boolean;
			visitors: boolean;
			/** What the AI help allows this user, when the config has `ai`; null without it. */
			ai: import('#lib/ai.js').AiMe | null;
			/**
			 * The shop's collections and currency, when the config has `shop`, and whether the user may refund and cancel
			 * orders (the API asks again); null without a shop.
			 */
			shop: { products: string; orders: string; currency: string; manage: boolean } | null;
			/** The links of `admin.links` in the config that the user's role sees. */
			links: import('@brace-cms/schema').ShownAdminLink[];
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
