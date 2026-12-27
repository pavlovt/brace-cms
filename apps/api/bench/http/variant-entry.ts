// What the benchmark takes from an application. `variants.ts` copies this file into each variant, where the
// imports find the application, its schema and its server.
export { serve } from '@hono/node-server';
export { defineConfig } from '@brace-cms/schema';
export { createApp } from './src/app.ts';
export { openDb } from './src/db.ts';
