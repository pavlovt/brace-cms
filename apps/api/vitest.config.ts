import { decorators } from 'hinojs/vite';
import { defineConfig } from 'vitest/config';

// Hino's controllers use standard decorators, which Vite's own transformer leaves as they are
export default defineConfig({ plugins: [decorators()] });
