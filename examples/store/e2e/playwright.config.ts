// One suite for every site of this folder. Start the CMS (`pnpm cms`) and one site, then point the suite at it:
//   BASE_URL=http://localhost:5301 pnpm e2e        (SvelteKit; Next is 5302, Nuxt 5303, Angular 5304)
// The sites all answer to the same contract, so the same tests must pass on each of them.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: '.',
	testMatch: /.*\.spec\.ts/,
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	use: {
		baseURL: process.env.BASE_URL ?? 'http://localhost:5301',
		locale: 'en-GB',
		trace: 'retain-on-failure',
	},
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
