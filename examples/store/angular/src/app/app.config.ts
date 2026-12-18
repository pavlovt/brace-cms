import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { provideRunes } from '@re-runes/angular';
import { provideRouter, withComponentInputBinding, withRouterConfig } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
	providers: [
		provideBrowserGlobalErrorListeners(),
		// a child route gets the language and the shell of the parent as inputs too; and the query is an input
		provideRouter(routes, withComponentInputBinding(), withRouterConfig({ paramsInheritanceStrategy: 'always' })),
		provideClientHydration(withEventReplay()),
		// browser values (the cart) give what the server gave while the page is taken over, then the real value
		provideRunes(),
	],
};
