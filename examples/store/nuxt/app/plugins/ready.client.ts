import { cartKey } from '@store/shared';

// the page can be used once Vue has taken it over: the tests wait for this before they click
export default defineNuxtPlugin((nuxtApp) => {
	nuxtApp.hook('app:mounted', () => {
		const cart = useCart();
		cart.load();
		addEventListener('storage', (e: StorageEvent) => e.key === cartKey && cart.load());
		document.documentElement.dataset.ready = 'true';
	});
});
