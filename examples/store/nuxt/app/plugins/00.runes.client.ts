import { hydration } from '@re-runes/vue';

// lets the state of re-runes match the server's page while the browser takes it over
export default defineNuxtPlugin((nuxtApp) => {
	nuxtApp.vueApp.use(hydration);
});
