import { defineConfig } from 'tsup';

export default defineConfig({
	entry: ['src/index.ts'],
	format: ['esm'],
	target: 'node24',
	clean: true,
	// node:sqlite and the like only exist with the prefix
	removeNodeProtocol: false,
	banner: { js: '#!/usr/bin/env node' },
});
