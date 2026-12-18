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
	// re-runes ($state, $derived, $effect) and BraceML templates
	vite: { plugins: [reRunes(), braceml()] },
	typescript: { strict: true },
	app: { head: { meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
});
