import { type ApplicationConfig, inject, mergeApplicationConfig, provideAppInitializer, TransferState } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { provideRunesServer } from '@re-runes/angular/server';
import { appConfig } from './app.config';
import { serverRoutes } from './app.routes.server';
import { CONFIG_KEY } from './core/config';

const server: ApplicationConfig = {
	providers: [
		provideServerRendering(withRoutes(serverRoutes)),
		// a write to state that every request shares fails the request
		provideRunesServer(),
		// the browser can't read the server's environment: it is handed what it needs with the page
		provideAppInitializer(() =>
			inject(TransferState).set(CONFIG_KEY, {
				cmsUrl: process.env['CMS_URL'] ?? process.env['PUBLIC_CMS_URL'] ?? 'http://localhost:4000',
				publicCmsUrl: process.env['PUBLIC_CMS_URL'] ?? 'http://localhost:4000',
				siteUrl: (process.env['SITE_URL'] ?? 'http://localhost:5304').replace(/\/+$/, ''),
			}),
		),
	],
};

export const serverConfig = mergeApplicationConfig(appConfig, server);
