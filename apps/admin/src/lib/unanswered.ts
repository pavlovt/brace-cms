// What the sign-in forms do when a submit gets no answer: they stay, and say so.
import type { ActionResult, SubmitFunction } from '$app/forms';

/**
 * Whether a form action got no answer: the request never reached the server (there is no status), or what answered
 * couldn't reach the content API. SvelteKit would replace the page with an error for it.
 */
export const unanswered = (result: ActionResult) =>
	result.type === 'error' && [undefined, 502, 503, 504].includes(result.status);

/** For `use:enhance`: keeps the form as typed when there was no answer, and tells `report` whether that happened. */
export const keepForm =
	(report: (down: boolean) => void, options?: { reset?: boolean }): SubmitFunction =>
	() => {
		report(false);
		return async ({ result, update }) => {
			if (unanswered(result)) report(true);
			else await update(options);
		};
	};
