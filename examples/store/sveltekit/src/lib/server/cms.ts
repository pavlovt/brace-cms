import { CMS_URL } from '$app/env/private';
import { createApi } from '@store/shared';

/** The CMS as the server reaches it (it may differ from the address the browser uses). */
export const cmsApi = (fetch: typeof globalThis.fetch) => createApi(CMS_URL, fetch);
