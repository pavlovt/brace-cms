import { braceml } from '@braceml/vue/vite';
import reRunes from '@re-runes/vue/vite';

export default defineNuxtConfig({
	compatibilityDate: '2026-12-01',
	devtools: { enabled: false },
	telemetry: false,
	css: ['@store/shared/styles.css'],
	// the CMS as the server reaches it, and as the browser does; this site's own address.
	// NUXT_CMS_URL, NUXT_PUBLIC_CMS_URL and NUXT_PUBLIC_SITE_URL change them.
	runtimeConfig: {
		cmsUrl: 'http://localhost:4000',
		public: { cmsUrl: 'http://localhost:4000', siteUrl: 'http://localhost:5303' },
	},
	// re-runes ($state, $derived, $effect) and BraceML templates; the package of re-runes is linked from a folder
	// next to the repository, which has a Vue of its own, so Vue is taken from here
	vite: { plugins: [reRunes(), braceml()], resolve: { dedupe: ['vue'] } },
	typescript: { strict: true },
	app: { head: { meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
});
