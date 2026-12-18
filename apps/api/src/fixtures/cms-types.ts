// Written by `brace-cms types`. Run it again after changing the config; edits here are lost.

import type * as brace from '@brace-cms/cms/client';

export type Locale = "en" | "bg";
export type Site = "main" | "shop";

export interface Settings {
	id: string;
	createdAt: string;
	updatedAt: string;
	publishedAt: string;
	siteName: string;
}

export interface Authors<D extends brace.Depth = 0> {
	id: string;
	createdAt: string;
	updatedAt: string;
	publishedAt: string;
	name: string;
	photo?: brace.Upload<D> | null;
}

export interface BlogPosts<D extends brace.Depth = 0> {
	id: string;
	createdAt: string;
	updatedAt: string;
	publishedAt: string;
	title: string;
	slug?: string | null;
	summary?: string | null;
	views?: number | null;
	featured?: boolean | null;
	price?: { amount: number; currency: string } | null;
	deposit?: { amount: number; currency: "EUR" } | null;
	day?: string | null;
	at?: string | null;
	kind: "news" | "guide";
	contact?: string | null;
	link?: string | null;
	color?: string | null;
	meta?: unknown;
	body?: brace.RichTextNode | null;
	author?: brace.Relation<Authors<brace.Less<D>>, D> | null;
	related?: brace.Relation<BlogPosts<brace.Less<D>>, D>[] | null;
	cover?: brace.Upload<D> | null;
	gallery?: brace.Upload<D>[] | null;
	seo: {
		title?: string | null;
		image?: brace.Upload<D> | null;
	};
	links: {
		id: string;
		url: string;
		author?: brace.Relation<Authors<brace.Less<D>>, D> | null;
	}[];
	content: (
		| {
			id: string;
			blockType: "hero";
			heading: string;
		}
		| {
			id: string;
			blockType: "divider";
		}
	)[];
	video?: string | null;
	notes?: string | null;
}

export interface Pages {
	id: string;
	createdAt: string;
	updatedAt: string;
	publishedAt: string;
	title: string;
}

export type Schema = {
	locale: Locale;
	site: Site;
	collections: {
		settings: {
			single: true;
			doc: Record<brace.Depth, Settings>;
			stage: never;
			sort: never;
			where: {};
		};
		authors: {
			single: false;
			doc: { [D in brace.Depth]: Authors<D> };
			stage: never;
			sort: "name" | "photo" | "createdAt" | "updatedAt" | "publishedAt";
			where: {
				id?: brace.IdFilter;
				createdAt?: brace.DatetimeFilter;
				updatedAt?: brace.DatetimeFilter;
				publishedAt?: brace.DatetimeFilter;
				name?: brace.TextFilter;
				photo?: brace.IdFilter;
			};
		};
		"blog-posts": {
			single: false;
			doc: { [D in brace.Depth]: BlogPosts<D> };
			stage: never;
			sort: "title" | "slug" | "summary" | "views" | "featured" | "price" | "price.amount" | "price.currency" | "deposit" | "deposit.amount" | "deposit.currency" | "day" | "at" | "kind" | "contact" | "link" | "color" | "meta" | "body" | "author" | "related" | "cover" | "gallery" | "seo" | "links" | "content" | "video" | "notes" | "createdAt" | "updatedAt" | "publishedAt";
			where: {
				id?: brace.IdFilter;
				createdAt?: brace.DatetimeFilter;
				updatedAt?: brace.DatetimeFilter;
				publishedAt?: brace.DatetimeFilter;
				title?: brace.TextFilter;
				slug?: brace.TextFilter;
				summary?: brace.TextFilter;
				views?: brace.NumberFilter;
				featured?: brace.BooleanFilter;
				price?: brace.ExistsFilter;
				"price.amount"?: brace.NumberFilter;
				"price.currency"?: brace.TextFilter;
				deposit?: brace.ExistsFilter;
				"deposit.amount"?: brace.NumberFilter;
				"deposit.currency"?: brace.TextFilter;
				day?: brace.DateFilter;
				at?: brace.DatetimeFilter;
				kind?: brace.SelectFilter<"news" | "guide">;
				contact?: brace.TextFilter;
				link?: brace.TextFilter;
				color?: brace.TextFilter;
				meta?: brace.ExistsFilter;
				body?: brace.ExistsFilter;
				author?: brace.IdFilter;
				related?: brace.IdsFilter;
				cover?: brace.IdFilter;
				gallery?: brace.IdsFilter;
				seo?: brace.ExistsFilter;
				links?: brace.ExistsFilter;
				content?: brace.ExistsFilter;
				video?: brace.TextFilter;
			};
		};
		pages: {
			single: false;
			doc: Record<brace.Depth, Pages>;
			stage: "draft" | "review";
			sort: "title" | "createdAt" | "updatedAt" | "publishedAt";
			where: {
				id?: brace.IdFilter;
				createdAt?: brace.DatetimeFilter;
				updatedAt?: brace.DatetimeFilter;
				publishedAt?: brace.DatetimeFilter;
				title?: brace.TextFilter;
			};
		};
	};
};
