import type { Locale } from './locales.js';

export interface Money {
	amount: number;
	currency: string;
}
export interface Media {
	id: string;
	url: string;
	alt?: string | null;
	filename?: string;
}
/** A rich text value: a ProseMirror document. */
export interface RichText {
	type: string;
	content?: RichText[];
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: { type: string; attrs?: Record<string, unknown> }[];
}
export interface Variant {
	name: string;
	sku?: string;
	price?: Money | null;
	stock?: number | null;
}
export interface Category {
	id: string;
	name: string;
	slug: string;
	description?: string;
}
export interface Product {
	id: string;
	title: string;
	slug: string;
	summary?: string;
	description?: RichText;
	image?: Media | null;
	category?: Category | null;
	featured?: boolean;
	price: Money;
	stock?: number | null;
	variants?: Variant[];
	seoTitle?: string;
	seoDescription?: string;
}
export interface Author {
	id: string;
	name: string;
	bio?: string;
}
export interface Post {
	id: string;
	title: string;
	slug: string;
	excerpt?: string;
	body?: RichText;
	cover?: Media | null;
	publishedOn?: string;
	author?: Author | null;
	products?: Product[];
	featured?: boolean;
	seoTitle?: string;
	seoDescription?: string;
}
export interface Page {
	id: string;
	title: string;
	slug: string;
	summary?: string;
	body?: RichText;
	template?: 'default' | 'faq';
	menu?: 'header' | 'footer' | 'none';
	seoTitle?: string;
	seoDescription?: string;
}
export interface Faq {
	id: string;
	question: string;
	answer: string;
}
export interface Settings {
	siteName: string;
	tagline?: string;
	contactEmail?: string;
	shippingNote?: string;
}
export interface List<T> {
	docs: T[];
	total: number;
	page: number;
	limit: number;
}
export interface Checkout {
	/** Stripe's page. */
	url: string;
	id: string;
}
export type Slugs = Record<Locale, string>;
