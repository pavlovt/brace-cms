import { Component } from '@angular/core';
import { CartView } from '../ui/cart-view.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-cart-page',
	imports: [CartView],
	templateUrl: './cart.component.html',
})
export class CartPage extends PageBase {}
