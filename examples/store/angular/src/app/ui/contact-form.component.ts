import { Component, inject, input } from '@angular/core';
import { $derived, $state } from '@re-runes/angular';
import { type Locale, messages } from '@store/shared';
import { Store } from '../core/store';

@Component({
	selector: 'app-contact-form',
	templateUrl: './contact-form.component.html',
})
export class ContactForm {
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly t = $derived(messages[this.locale()]);
	protected form = $state({ name: '', email: '', message: '' });
	protected status = $state<'idle' | 'sending' | 'sent' | 'failed'>('idle');

	protected async send(event: Event) {
		event.preventDefault();
		this.status = 'sending';
		try {
			await this.store.api.sendContact({ ...this.form });
			this.status = 'sent';
			this.form = { name: '', email: '', message: '' };
		} catch {
			this.status = 'failed';
		}
	}
	protected set(field: 'name' | 'email' | 'message', event: Event) {
		this.form[field] = (event.target as HTMLInputElement).value;
	}
}
