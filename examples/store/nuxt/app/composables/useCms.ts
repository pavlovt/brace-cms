import { createApi, defaultLocale, isLocale, type Locale } from '@store/shared';

/** The CMS: by its address on the server, and by the one the browser can reach in the browser. */
export const useCms = () => {
	const config = useRuntimeConfig();
	return createApi(import.meta.server ? config.cmsUrl : config.public.cmsUrl);
};
/** The CMS as the browser reaches it: for pictures, the checkout and the contact form. */
export const usePublicCms = () => useRuntimeConfig().public.cmsUrl;

/** The language of the address. Anything else was already refused by the route middleware. */
export const useLocale = (): Locale => {
	const first = String(useRoute().params.locale);
	return isLocale(first) ? first : defaultLocale;
};
