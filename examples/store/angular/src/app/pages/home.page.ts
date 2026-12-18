import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { HomeView } from '../core/views';
import { PostCard } from '../ui/post-card.component';
import { ProductCard } from '../ui/product-card.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-home',
	imports: [RouterLink, ProductCard, PostCard],
	templateUrl: './home.component.html',
})
export class HomePage extends PageBase {
	readonly view = input.required<HomeView>();
}
