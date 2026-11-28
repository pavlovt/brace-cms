import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { braceml } from '@braceml/svelte';
import { defineConfig } from 'vite';

// GitHub Pages serves the site from /brace-cms/; locally it runs at the root
const base = (process.env.BASE_PATH ?? '') as '' | `/${string}`;
const origin = ':protocol://:domain(.*)::port?';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// braceml() must run before vitePreprocess so <script lang="ts"> keeps working
			preprocess: [braceml(), vitePreprocess()],
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true),
			},
			adapter: adapter({ fallback: '404.html' }),
			// absolute paths, because localizeHref() can't localize the relative ones resolve() returns
			paths: { base, relative: false },
		}),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			emitTsDeclarations: true,
			// a static site can only pick the language from the URL
			strategy: ['url', 'baseLocale'],
			trailingSlash: 'always',
			// the locale segment comes after the base path: /brace-cms/bg/docs/
			urlPatterns: [
				{
					pattern: `${origin}${base}/:path(.*)?`,
					localized: [
						['bg', `${origin}${base}/bg/:path(.*)?`],
						['en', `${origin}${base}/:path(.*)?`],
					],
				},
			],
		}),
	],
	// the guides are read from docs/ at the repository root
	server: { fs: { allow: ['../..'] } },
});
