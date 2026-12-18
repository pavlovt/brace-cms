import { inject, InjectionToken, makeStateKey, TransferState } from '@angular/core';

export interface StoreConfig {
	/** The CMS as the server reaches it. */
	cmsUrl: string;
	/** The CMS as the browser reaches it: for pictures, the checkout and the contact form. */
	publicCmsUrl: string;
	/** This site's own address, for canonical links and Stripe's return pages. */
	siteUrl: string;
}

export const CONFIG_KEY = makeStateKey<StoreConfig>('store-config');
const defaults: StoreConfig = {
	cmsUrl: 'http://localhost:4000',
	publicCmsUrl: 'http://localhost:4000',
	siteUrl: 'http://localhost:5304',
};

export const STORE_CONFIG = new InjectionToken<StoreConfig>('StoreConfig', {
	providedIn: 'root',
	factory: () => inject(TransferState).get(CONFIG_KEY, defaults),
});
