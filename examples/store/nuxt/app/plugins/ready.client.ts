// the page can be used once Vue has taken it over: the tests wait for this before they click
export default defineNuxtPlugin((nuxtApp) => {
	nuxtApp.hook('app:mounted', () => {
		document.documentElement.dataset.ready = 'true';
	});
});
