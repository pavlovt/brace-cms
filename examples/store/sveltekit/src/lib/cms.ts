import { PUBLIC_CMS_URL } from '$app/env/public';
import { createApi } from '@store/shared';

/** The address of the CMS as the browser reaches it: for pictures, the cart's checkout and the contact form. */
export const cmsUrl = () => PUBLIC_CMS_URL;
export const browserApi = () => createApi(PUBLIC_CMS_URL);
