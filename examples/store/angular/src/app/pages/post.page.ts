import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { fill, formatDate, mediaUrl } from '@store/shared';
import { Store } from '../core/store';
import type { PostView } from '../core/views';
import { NotFound } from '../ui/not-found.component';
import { ProductCard } from '../ui/product-card.component';
import { Prose } from '../ui/prose.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-post',
	imports: [RouterLink, ProductCard, Prose, NotFound],
	templateUrl: './post.component.html',
})
export class PostPage extends PageBase {
	readonly view = input.required<PostView | null>();
	private readonly store = inject(Store);
	protected readonly formatDate = formatDate;
	protected readonly cover = $derived(mediaUrl(this.store.cmsUrl, this.view()?.post.cover));
	protected by(name: string) {
		return fill(this.t.blog.by, { name });
	}
}
