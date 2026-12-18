import { inject, Injectable, makeStateKey, PLATFORM_ID, TransferState } from '@angular/core';
import { isPlatformServer } from '@angular/common';
import { createApi, type Category, type Locale, type Page, type Settings } from '@store/shared';
import { STORE_CONFIG } from './config';

export interface ShellData {
	settings: Settings;
	header: Page[];
	footer: Page[];
}

/** The CMS, for a page's resolver. */
@Injectable({ providedIn: 'root' })
export class Store {
	private readonly config = inject(STORE_CONFIG);
	private readonly state = inject(TransferState);
	private readonly server = isPlatformServer(inject(PLATFORM_ID));
	readonly api = createApi(this.server ? this.config.cmsUrl : this.config.publicCmsUrl);
	readonly cmsUrl = this.config.publicCmsUrl;

	/**
	 * Reads from the CMS on the server and hands the answer to the browser with the page; the browser uses it once,
	 * instead of asking again while it takes the page over.
	 */
	async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
		const stateKey = makeStateKey<T>(key);
		if (!this.server && this.state.hasKey(stateKey)) {
			const value = this.state.get(stateKey, undefined as T);
			this.state.remove(stateKey);
			return value;
		}
		const value = await load();
		if (this.server) this.state.set(stateKey, value);
		return value;
	}

	shell(locale: Locale): Promise<ShellData> {
		return this.cached(`shell:${locale}`, async () => {
			const [settings, pages] = await Promise.all([this.api.settings(locale), this.api.pages(locale)]);
			return { settings, header: pages.filter((p) => p.menu === 'header'), footer: pages.filter((p) => p.menu === 'footer') };
		});
	}
	categories(locale: Locale): Promise<Category[]> {
		return this.cached(`categories:${locale}`, () => this.api.categories(locale));
	}
}
