import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { formatDate, href, type Locale, mediaUrl, messages, type Post } from '@store/shared';
import { Store } from '../core/store';

@Component({
	selector: 'li[app-post-card]',
	imports: [RouterLink],
	host: { class: 'card' },
	templateUrl: './post-card.component.html',
})
export class PostCard {
	readonly post = input.required<Post>();
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly formatDate = formatDate;
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly image = $derived(mediaUrl(this.store.cmsUrl, this.post().cover));
	protected readonly link = $derived(href(this.locale(), 'blog', this.post().slug));
}
