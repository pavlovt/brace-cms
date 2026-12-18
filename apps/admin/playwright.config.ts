// End-to-end tests of the admin, against the built brace-cms: `pnpm build`, then `pnpm e2e`.
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4500);
const mailPort = Number(process.env.E2E_MAIL_PORT ?? 4526);

export default defineConfig({
	testDir: './e2e',
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	use: {
		baseURL: `http://localhost:${port}`,
		locale: 'en-GB',
		trace: 'retain-on-failure',
		// the provider tests follow a sign-in to GitHub's address; it must not reach the real GitHub
		launchOptions: { args: ['--host-resolver-rules=MAP github.com ~NOTFOUND'] },
		screenshot: 'only-on-failure',
	},
	projects: [
		// the first-run page makes the admin everyone else logs in as
		{ name: 'setup', testMatch: /setup\.spec\.ts/ },
		{
			name: 'chromium',
			testIgnore: /(setup|global|ai-rights)\.spec\.ts/,
			dependencies: ['setup'],
			use: { ...devices['Desktop Chrome'], storageState: 'e2e/.run/admin.json' },
		},
		// what changes the whole server (the content model, rules for every user) runs alone, last
		{
			name: 'global',
			testMatch: /global\.spec\.ts/,
			dependencies: ['chromium'],
			fullyParallel: false,
			use: { ...devices['Desktop Chrome'], storageState: 'e2e/.run/admin.json' },
		},
		// what needs a second admin, which the user tests would count as one too many: after everything else
		{
			name: 'rights',
			testMatch: /ai-rights\.spec\.ts/,
			dependencies: ['global'],
			fullyParallel: false,
			use: { ...devices['Desktop Chrome'], storageState: 'e2e/.run/admin.json' },
		},
	],
	webServer: [
		{ command: 'node e2e/inbox.mjs', url: `http://127.0.0.1:${mailPort}`, reuseExistingServer: false },
		// a fresh database each run, so an earlier run's server can't be reused
		{ command: 'node e2e/serve.mjs', url: `http://localhost:${port}/api/auth/status`, reuseExistingServer: false, timeout: 60_000 },
	],
});
