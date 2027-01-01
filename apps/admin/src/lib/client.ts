import { page } from '$app/state';
import { createClient } from 'getby.js';

/**
 * The client of the browser, for the admin's own routes. A switch of the site and a sign out reload the page, which
 * empties it. Its answers are JSON: the sign-in page, sent in place of one when a session has ended, is a failure.
 */
export const http = createClient({ responseType: 'json' });

/** Whose an answer is, for the `cache` of a call: the user and the site are in cookies, so no URL says them. */
export const whose = () => ({ scope: `${page.data.user?.id ?? ''} ${page.data.site ?? ''}` });
