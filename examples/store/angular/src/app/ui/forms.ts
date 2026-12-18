import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
	cartTotal,
	checkoutError,
	checkoutItems,
	fill,
	formatMoney,
	href,
	mediaUrl,
	messages,
	soldOut,
	stockOf,
	type CartLine,
	type Locale,
	type Product,
} from '@store/shared';
import { CartService } from '../core/cart';
import { Store } from '../core/store';

/** The size and quantity of a product, and the button that puts it in the cart. */
@Component({
	selector: 'app-add-to-cart',
	template: `
		<form (submit)="add($event)">
			@if (variants().length) {
				<div class="field">
					<label for="variant">{{ t().shop.option }}</label>
					<select id="variant" name="variant" (change)="choose($event)">
						@for (v of variants(); track v.name) {
							<option [value]="v.name" [selected]="v.name === variant()" [disabled]="v.stock === 0">
								{{ v.name }}{{ v.stock === 0 ? ' – ' + t().shop.soldOut : '' }}
							</option>
						}
					</select>
				</div>
			}
			<div class="row">
				<div class="field">
					<label for="quantity">{{ t().shop.quantity }}</label>
					<input id="quantity" type="number" min="1" [max]="left() ?? 99" [value]="quantity()" (input)="typed($event)" />
				</div>
				<button class="btn" type="submit" [disabled]="unavailable()">{{ unavailable() ? t().shop.soldOut : t().shop.add }}</button>
			</div>
			@if (low()) {
				<p class="card__meta">{{ low() }}</p>
			}
			<p class="notice notice--ok" role="status" [hidden]="!added()">{{ added() ? t().shop.added : '' }}</p>
		</form>
	`,
})
export class AddToCart {
	readonly product = input.required<Product>();
	readonly locale = input.required<Locale>();
	private readonly cart = inject(CartService);
	private readonly store = inject(Store);
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly variants = computed(() => this.product().variants ?? []);
	// starts on the first size that can be bought
	private readonly chosen = signal<string | null>(null);
	protected readonly variant = computed(() => this.chosen() ?? this.variants().find((v) => v.stock !== 0)?.name ?? '');
	protected readonly quantity = signal(1);
	protected readonly added = signal(false);
	protected readonly left = computed(() => stockOf(this.product(), this.variant() || undefined));
	protected readonly unavailable = computed(() => soldOut(this.product()) || this.left() === 0);
	protected readonly low = computed(() => {
		const n = this.left();
		return n !== null && n > 0 && n <= 5 ? fill(this.t().shop.lowStock, { n }) : '';
	});
	private readonly unit = computed(() => this.variants().find((v) => v.name === this.variant())?.price ?? this.product().price);

	protected choose(event: Event) {
		this.chosen.set((event.target as HTMLSelectElement).value);
		this.added.set(false);
	}
	protected typed(event: Event) {
		const n = (event.target as HTMLInputElement).valueAsNumber;
		if (n >= 1) this.quantity.set(n);
	}
	protected add(event: Event) {
		event.preventDefault();
		const product = this.product();
		this.cart.add(
			{
				product: product.id,
				...(this.variant() ? { variant: this.variant() } : {}),
				title: product.title,
				slug: product.slug,
				unit: this.unit(),
				image: mediaUrl(this.store.cmsUrl, product.image),
			},
			this.quantity(),
		);
		this.added.set(true);
	}
}

@Component({
	selector: 'app-cart',
	imports: [RouterLink],
	template: `
		@if (cart.lines().length === 0) {
			<p>{{ t().cart.empty }}</p>
			<p>
				<a class="btn" [routerLink]="shop()">{{ t().cart.continue }}</a>
			</p>
		} @else {
			<form (submit)="pay($event)">
				<table class="cart">
					<thead>
						<tr>
							<th>{{ t().cart.product }}</th>
							<th>{{ t().cart.price }}</th>
							<th>{{ t().cart.quantity }}</th>
							<th></th>
						</tr>
					</thead>
					<tbody>
						@for (line of cart.lines(); track line.product + (line.variant ?? '')) {
							<tr>
								<td>
									<div class="cart__item">
										@if (line.image) {
											<img [src]="line.image" alt="" width="64" height="64" />
										}
										<span>
											<a [routerLink]="productLink(line)">{{ line.title }}</a>
											@if (line.variant) {
												<br /><span class="card__meta">{{ line.variant }}</span>
											}
										</span>
									</div>
								</td>
								<td class="price">{{ money(line.unit) }}</td>
								<td>
									<input
										type="number"
										min="1"
										max="99"
										[attr.aria-label]="t().cart.quantity"
										[value]="line.quantity"
										(input)="typed(line, $event)"
										(blur)="reset($event, line)"
									/>
								</td>
								<td>
									<button class="btn btn--ghost btn--small" type="button" (click)="cart.set(line, 0)">{{ t().cart.remove }}</button>
								</td>
							</tr>
						}
					</tbody>
				</table>
				<p class="cart__total">
					{{ t().cart.total }}: <span data-testid="cart-total">{{ total() }}</span>
				</p>
				<div class="cart__actions">
					<div class="field">
						<label for="email">{{ t().cart.email }}</label>
						<input id="email" type="email" autocomplete="email" (input)="email.set($any($event.target).value)" />
						<span class="card__meta">{{ t().cart.note }}</span>
					</div>
					<button class="btn" type="submit" [disabled]="busy()">{{ busy() ? t().cart.working : t().cart.checkout }}</button>
				</div>
				@if (problem()) {
					<p class="notice notice--error" role="alert">{{ problem() }}</p>
				}
			</form>
		}
	`,
})
export class CartView {
	readonly locale = input.required<Locale>();
	protected readonly cart = inject(CartService);
	private readonly store = inject(Store);
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly shop = computed(() => href(this.locale(), 'shop'));
	protected readonly total = computed(() => formatMoney(cartTotal(this.cart.lines()), this.locale()));
	protected readonly email = signal('');
	protected readonly busy = signal(false);
	protected readonly problem = signal('');

	protected money = (unit: CartLine['unit']) => formatMoney(unit, this.locale());
	protected productLink = (line: CartLine) => href(this.locale(), 'shop', line.slug);

	protected typed(line: CartLine, event: Event) {
		// while typing, only a number that makes sense counts: an empty box is not "remove"
		const n = (event.target as HTMLInputElement).valueAsNumber;
		if (n >= 1) this.cart.set(line, n);
	}
	protected reset(event: Event, line: CartLine) {
		(event.target as HTMLInputElement).value = String(line.quantity);
	}
	protected async pay(event: Event) {
		event.preventDefault();
		this.busy.set(true);
		this.problem.set('');
		try {
			// the CMS reads every price again; the cart sends only what and how many
			const { url } = await this.store.api.checkout(checkoutItems(this.cart.lines()), this.locale(), this.email().trim() || undefined);
			location.href = url;
		} catch (e) {
			this.problem.set(this.t().cart.errors[checkoutError(e)]);
			this.busy.set(false);
		}
	}
}

@Component({
	selector: 'app-contact-form',
	template: `
		<form (submit)="send($event)">
			<div class="field">
				<label for="name">{{ t().contact.name }}</label>
				<input id="name" name="name" autocomplete="name" required maxlength="100" [value]="name()" (input)="name.set($any($event.target).value)" />
			</div>
			<div class="field">
				<label for="email">{{ t().contact.email }}</label>
				<input id="email" name="email" type="email" autocomplete="email" required [value]="email()" (input)="email.set($any($event.target).value)" />
			</div>
			<div class="field">
				<label for="message">{{ t().contact.message }}</label>
				<textarea id="message" name="message" required maxlength="4000" [value]="message()" (input)="message.set($any($event.target).value)"></textarea>
			</div>
			<button class="btn" type="submit" [disabled]="status() === 'sending'">
				{{ status() === 'sending' ? t().contact.sending : t().contact.send }}
			</button>
			@if (status() === 'sent') {
				<p class="notice notice--ok" role="status">{{ t().contact.sent }}</p>
			}
			@if (status() === 'failed') {
				<p class="notice notice--error" role="alert">{{ t().contact.error }}</p>
			}
		</form>
	`,
})
export class ContactForm {
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly name = signal('');
	protected readonly email = signal('');
	protected readonly message = signal('');
	protected readonly status = signal<'idle' | 'sending' | 'sent' | 'failed'>('idle');

	protected async send(event: Event) {
		event.preventDefault();
		this.status.set('sending');
		try {
			await this.store.api.sendContact({ name: this.name(), email: this.email(), message: this.message() });
			this.status.set('sent');
			this.name.set('');
			this.email.set('');
			this.message.set('');
		} catch {
			this.status.set('failed');
		}
	}
}
