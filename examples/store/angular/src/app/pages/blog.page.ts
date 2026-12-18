import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { resource } from '@re-runes/angular/reactivity';
import { readBlog } from '../core/lists';
import { Store } from '../core/store';
import type { BlogView } from '../core/views';
import { Pager } from '../ui/pager.component';
import { PostCard } from '../ui/post-card.component';
import { PageBase } from './page-base';

/** The blog's list, followed through the query of the address and kept per page, as the shop's is. */
@Component({
	selector: 'app-blog',
	imports: [PostCard, Pager],
	templateUrl: './blog.component.html',
})
export class BlogPage extends PageBase {
	private readonly store = inject(Store);
	private readonly route = inject(ActivatedRoute);
	private readonly resolved: BlogView = this.route.snapshot.data['view'];
	private readonly address = toSignal(this.route.queryParams, { initialValue: this.route.snapshot.queryParams });
	protected readonly current = $derived(readBlog(this.address()));
	protected readonly posts = resource(
		() => this.current,
		(page) => this.store.api.posts(this.locale(), { page, limit: 9 }),
		{ hydrate: this.resolved.hydrate, keepPrevious: true, staleTime: 60_000, name: 'posts' },
	);
}
