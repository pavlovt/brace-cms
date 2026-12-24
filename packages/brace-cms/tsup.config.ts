import { copyFileSync, cpSync, rmSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
	// bundle.js is what a single-file build's entry calls
	entry: ['src/index.ts', 'src/cli.ts', 'src/client.ts', 'src/server.ts', 'src/bundle.ts'],
	format: ['esm'],
	target: 'node24',
	clean: true,
	// node:sqlite only exists with the prefix
	removeNodeProtocol: false,
	// the workspace packages are TypeScript source, so they go into the bundle; so do Hino and brace-i18n, which
	// are not on npm yet and are installed from vendor/ (docs/hino-plan.md)
	noExternal: ['@brace-cms/schema', '@brace-cms/api', 'brace-auth', 'hinojs', 'brace-i18n'],
	// loaded only when the config translates with Claude
	external: ['@anthropic-ai/sdk'],
	dts: { entry: ['src/index.ts', 'src/client.ts', 'src/server.ts'] },
	onSuccess: async () => {
		// the admin is a built SvelteKit app (adapter-node) with its dependencies bundled
		rmSync('dist/admin', { recursive: true, force: true });
		cpSync('../../apps/admin/build', 'dist/admin', { recursive: true });
		// the reference for AI assistants, at node_modules/@brace-cms/cms/dist/llms.txt
		copyFileSync('../../docs/llms.txt', 'dist/llms.txt');
	},
});
