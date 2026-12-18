<script lang="ts">
	import { href, messages, sorts } from '@store/shared';
	import Pagination from '#lib/components/Pagination.svelte';
	import ProductCard from '#lib/components/ProductCard.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);

	/** The shop's address with some of its choices changed. */
	const link = (changes: { category?: string | null; page?: number }) => {
		const params = new URLSearchParams();
		const category = changes.category === undefined ? data.category : changes.category;
		if (category) params.set('category', category);
		if (data.sort !== 'title') params.set('sort', data.sort);
		if (changes.page && changes.page > 1) params.set('page', String(changes.page));
		const text = params.toString();
		return href(locale, 'shop') + (text ? `?${text}` : '');
	};
</script>

<template lang="braceml">
  Seo title={t.shop.title} siteName={data.settings.siteName} locale={locale}
  div class="page container" {
    h1 '{t.shop.title}'
    div class="filters" {
      nav aria-label={t.shop.categories} {
        ul {
          li {
            a(
              href={link({ category: null })}
              aria-current={!data.category ? 'true' : undefined}
            ) '{t.shop.all}'
          }
          each data.categories as c (c.id) {
            li {
              a(
                href={link({ category: c.id })}
                aria-current={data.category === c.id ? 'true' : undefined}
              ) '{c.name}'
            }
          }
        }
      }
      /* a plain GET form: it works before the page's script has loaded, and without it */
      form method="get" action={href(locale, 'shop')} {
        if data.category {
          input type="hidden" name="category" value={data.category}
        }
        label for="sort" '{t.shop.sortBy}'
        select(
          id="sort"
          name="sort"
          value={data.sort}
          onchange={(e) => e.currentTarget.form?.requestSubmit()}
        ) {
          each Object.keys(sorts) as key (key) {
            option value={key} '{t.shop.sort[key as keyof typeof t.shop.sort]}'
          }
        }
        noscript {
          button class="btn btn--small" type="submit" '{t.shop.sortBy}'
        }
      }
    }
    if data.products.docs.length {
      ul class="grid" data-testid="products" {
        each data.products.docs as product (product.id) {
          ProductCard product={product} locale={locale}
        }
      }
      Pagination(
        locale={locale}
        page={data.products.page}
        total={data.products.total}
        limit={data.products.limit}
        link={(n) => link({ page: n })}
      )
    } else {
      p '{t.shop.none}'
    }
  }
</template>
