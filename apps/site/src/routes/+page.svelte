<script lang="ts">
	import { asset, resolve } from '$app/paths';
	import { buttonVariants } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';

	const features = [
		{ title: m.feature_model_title, text: m.feature_model_text, guide: 'content-model' },
		{ title: m.feature_workflow_title, text: m.feature_workflow_text, guide: 'publishing' },
		{ title: m.feature_media_title, text: m.feature_media_text, guide: 'media' },
		{ title: m.feature_api_title, text: m.feature_api_text, guide: 'api' },
		{ title: m.feature_access_title, text: m.feature_access_text, guide: 'access' },
		{ title: m.feature_sqlite_title, text: m.feature_sqlite_text, guide: 'deployment' },
		{ title: m.feature_ai_title, text: m.feature_ai_text, guide: 'ai' },
		{ title: m.feature_shop_title, text: m.feature_shop_text, guide: 'shop' },
		{ title: m.feature_deploy_title, text: m.feature_deploy_text, guide: 'flags' },
	];

	/**
	 * A whole <pre> block as HTML. BraceML puts the children of <pre> on indented lines of their
	 * own, and that whitespace would show (BUGS.md).
	 */
	const code = (text: string) =>
		`<pre class="overflow-x-auto rounded-lg border bg-muted p-4 text-sm" dir="ltr"><code>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>`;

	const install = '$ npm install @brace-cms/cms';
	const run = '$ npx brace-cms\nbrace-cms on http://localhost:4000';
	const config = `// cms.config.ts
import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'richText' },
			],
		},
	],
});`;
</script>

<template lang="braceml">
	svelte:head > title 'brace-cms · {m.tagline()}'

	section class="border-b" {
		div class="mx-auto grid max-w-7xl gap-10 px-4 py-16 lg:grid-cols-2 lg:py-24" {
			div class="grid content-center gap-6" {
				h1 class="text-4xl font-semibold tracking-tight sm:text-5xl" {
					'brace-cms'
					span class="mt-2 block text-2xl font-normal text-muted-foreground sm:text-3xl" '{m.tagline()}'
				}
				p class="max-w-xl text-lg text-muted-foreground" '{m.hero_text()}'
				div class="flex flex-wrap gap-3" {
					a href={localizeHref(resolve('/docs/[[slug]]', { slug: 'getting-started' }))} class={buttonVariants({ size: 'lg' })} '{m.get_started()}'
					a href={localizeHref(resolve('/tour'))} class={buttonVariants({ size: 'lg', variant: 'outline' })} '{m.see_tour()}'
				}
				p class="text-sm text-muted-foreground" '{m.hero_facts()}'
			}
			div class="grid min-w-0 content-center gap-3" {
				@html code(install)
				@html code(config)
				@html code(run)
			}
		}
	}

	section class="mx-auto w-full max-w-7xl px-4 pt-16" {
		a href={localizeHref(resolve('/tour'))} class="block" aria-label={m.see_tour()} {
			img src={asset('/tour/editor-light.webp')} alt="" width=1440 height=900 class="w-full rounded-lg border shadow-sm dark:hidden"
			img src={asset('/tour/editor-dark.webp')} alt="" width=1440 height=900 class="hidden w-full rounded-lg border shadow-sm dark:block"
		}
	}

	section class="mx-auto w-full max-w-7xl px-4 py-16" {
		h2 class="text-2xl font-semibold tracking-tight" '{m.features_title()}'
		ul class="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3" {
			each features as feature (feature.guide) {
				li class="rounded-lg border p-5" {
					h3 class="font-medium" '{feature.title()}'
					p class="mt-2 text-sm text-muted-foreground" '{feature.text()}'
					a href={localizeHref(resolve('/docs/[[slug]]', { slug: feature.guide }))} class="mt-3 inline-block text-sm underline underline-offset-4" '{m.read_more()}'
				}
			}
		}
	}

	section class="border-t bg-muted/40" {
		div class="mx-auto grid max-w-7xl gap-4 px-4 py-12 md:grid-cols-2" {
			div {
				h2 class="text-xl font-semibold tracking-tight" '{m.fit_title()}'
				p class="mt-2 text-muted-foreground" {
					'{m.fit_text()} '
					a href={localizeHref(resolve('/docs/[[slug]]', { slug: 'integration' }))} class="underline underline-offset-4" '{m.fit_link()}'
				}
			}
			div {
				h2 class="text-xl font-semibold tracking-tight" '{m.braceml_title()}'
				p class="mt-2 text-muted-foreground" {
					'{m.braceml_text()} '
					a href=https://pavlovt.github.io/braceml/ class="underline underline-offset-4" '{m.braceml_link()}'
				}
			}
		}
	}
</template>
