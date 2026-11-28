// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			/** The API session token from the cookie, if any. */
			token: string | null;
			user: { id: string; email: string } | null;
			/** Set when the API couldn't be reached while checking the session. */
			apiError: string | null;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
