// What the end-to-end tests share: the API as the admin made by setup.spec.ts, users of other
// roles, and the mail brace-cms sends.
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
	test as base,
	expect,
	request,
	type APIRequestContext,
	type Browser,
	type Locator,
	type Page,
} from '@playwright/test';

export { expect };

export const port = Number(process.env.E2E_PORT ?? 4500);
export const baseURL = `http://localhost:${port}`;
const mailURL = `http://127.0.0.1:${process.env.E2E_MAIL_PORT ?? 4526}`;
export const adminState = fileURLToPath(new URL('./.run/admin.json', import.meta.url));
export const admin = { email: 'admin@example.com', password: 'e2e-admin-password' };

/** A name no other test uses, as tests share one database. */
export const unique = (prefix: string) =>
	`${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The admin's API token: the session cookie setup.spec.ts saved. */
const adminToken = () => {
	const state = JSON.parse(readFileSync(adminState, 'utf8')) as { cookies: { name: string; value: string }[] };
	const cookie = state.cookies.find((c) => c.name === 'brace_session');
	if (!cookie) throw new Error('setup.spec.ts saved no session');
	return cookie.value;
};

/** Calls the API, failing the test on an error, and returns the JSON answer. */
export type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

const makeApi =
	(ctx: APIRequestContext): Api =>
	async (method, path, body) => {
		const res = await ctx.fetch(path, { method, data: body });
		const text = await res.text();
		if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${text}`);
		return text ? JSON.parse(text) : undefined;
	};

/** A user of a role, made through an invite, with a session of their own. */
export async function createUser(api: Api, role: string, email = `${unique(role).replace(' ', '-')}@example.com`) {
	const password = 'e2e-user-password';
	const invite = await api<{ token: string }>('POST', '/api/users/invites', { email, role });
	const ctx = await request.newContext({ baseURL });
	const accepted = await ctx.post(`/api/auth/invite/${invite.token}`, { data: { password } });
	expect(accepted.ok(), await accepted.text()).toBe(true);
	const login = await ctx.post('/api/auth/login', { data: { email, password } });
	const { token } = await login.json();
	await ctx.dispose();
	return { email, password, token };
}

/**
 * Makes goto and reload wait until SvelteKit has started in the page: a click before that sends
 * a form the plain HTML way, or does nothing on a button that only has a script.
 */
function waitForApp(page: Page) {
	for (const name of ['goto', 'reload'] as const) {
		const original = page[name].bind(page) as (...args: any[]) => Promise<any>;
		(page as any)[name] = async (...args: any[]) => {
			const res = await original(...args);
			await page.waitForLoadState('networkidle');
			return res;
		};
	}
	return page;
}

/** A page of a new browser context, logged in with a session token, or else with no session. */
export async function pageWithToken(browser: Browser, token?: string): Promise<Page> {
	// the project's storageState would make it the admin otherwise
	const context = await browser.newContext({ baseURL, locale: 'en-GB', storageState: { cookies: [], origins: [] } });
	if (token)
		await context.addCookies([{ name: 'brace_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' }]);
	return waitForApp(await context.newPage());
}

/**
 * The input of a field by its label, which ends in * when the field is required. A top-level field
 * comes before a field of the same name in a group, such as the title and the SEO title.
 */
export const field = (scope: Page | Locator, label: string) =>
	scope.getByLabel(new RegExp(`^${label.replace(/[()]/g, '\\$&')}\\*?$`)).first();

type Mail = { to: string[]; from: string; subject: string; text: string };

/** Waits for the newest message to an address, and returns it. */
export async function mailTo(address: string, after = 0): Promise<Mail> {
	let found: Mail | undefined;
	await expect
		.poll(
			async () => {
				const all = (await (await fetch(mailURL)).json()) as Mail[];
				found = all
					.slice(after)
					.filter((m) => m.to.includes(address.toLowerCase()))
					.pop();
				return found;
			},
			{ message: `no email to ${address}`, timeout: 10_000 },
		)
		.toBeTruthy();
	return found!;
}

/** The address webhooks are sent to in the tests; /fail answers with a 500. */
export const hookURL = `${mailURL}/hook`;

/** The webhooks received so far. */
export const hooksReceived = async () =>
	(await (await fetch(`${mailURL}/hooks`)).json()) as { path: string; headers: Record<string, string>; body: string }[];

/** What the fake AI model has been asked so far: the instructions and text of each question, and any key header. */
export const aiRequests = async () =>
	(await (await fetch(`${mailURL}/ai/requests`)).json()) as {
		authorization: string | null;
		schema: string;
		fields: string[];
		system: string;
		user: string;
		image: boolean;
	}[];

/** Every message to an address so far. */
export const mailsTo = async (address: string) =>
	((await (await fetch(mailURL)).json()) as Mail[]).filter((m) => m.to.includes(address.toLowerCase()));

/** How many messages the mail server has, to wait only for later ones with mailTo. */
export const mailCount = async () => ((await (await fetch(mailURL)).json()) as Mail[]).length;

/** The first link to the admin in a message. */
export const linkIn = (mail: Mail) => {
	const link = mail.text.match(/https?:\/\/\S+/)?.[0];
	if (!link) throw new Error(`no link in: ${mail.text}`);
	return link;
};

export const test = base.extend<{ api: Api }>({
	page: async ({ page }, use) => {
		await use(waitForApp(page));
	},
	api: async ({}, use) => {
		const ctx = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${adminToken()}` } });
		await use(makeApi(ctx));
		await ctx.dispose();
	},
});

/** A notification with exactly this text. */
export const toast = (page: Page, text: string) =>
	page
		.locator('[data-sonner-toast] [data-title]')
		.filter({ hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });

/** A PNG of one colour, made here so the tests need no image files. */
export function png(width = 40, height = 30, rgb: [number, number, number] = [200, 60, 40]) {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc32(body), body.length + 4);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
	const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', header),
		chunk('IDAT', pixels),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

/** Uploads a file to the media library as the admin, and returns it. */
export async function upload(name: string, mimeType = 'image/png', buffer = png(), alt?: string) {
	const ctx = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${adminToken()}` } });
	const res = await ctx.post('/api/media', {
		multipart: { file: { name, mimeType, buffer }, ...(alt ? { alt } : {}) },
	});
	const text = await res.text();
	await ctx.dispose();
	if (!res.ok()) throw new Error(`upload ${name}: ${res.status()} ${text}`);
	return JSON.parse(text) as { id: string; filename: string; url: string };
}

/** The code an authenticator app shows for a base32 secret, `offset` seconds from now (RFC 6238). */
export function totp(secret: string, offset = 0) {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = '';
	for (const char of secret.replace(/[\s=-]/g, '').toUpperCase())
		bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
	const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor((Date.now() / 1000 + offset) / 30)));
	const hash = createHmac('sha1', key).update(counter).digest();
	const at = hash[hash.length - 1] & 0xf;
	return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Sets up two-factor login on the account page, and returns the secret and the backup codes. */
export async function turnOn(page: Page, password = 'e2e-user-password') {
	await page.goto('/account');
	await page.getByRole('button', { name: 'Set up' }).click();
	await expect(page.getByRole('img', { name: /QR/i })).toBeVisible();
	const secret = (await page.locator('code').first().innerText()).replace(/\s/g, '');
	// a wrong code doesn't turn it on
	await page.getByLabel('Code', { exact: true }).fill('000000');
	await page.locator('input[name=password]').first().fill(password);
	await page.getByRole('button', { name: 'Turn on' }).click();
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByLabel('Code', { exact: true }).fill(totp(secret));
	await page.locator('input[name=password]').first().fill(password);
	await page.getByRole('button', { name: 'Turn on' }).click();
	const codes = page.getByRole('status').filter({ hasText: 'Your backup codes' });
	await expect(codes).toBeVisible();
	const backup = await codes.getByRole('listitem').allInnerTexts();
	expect(backup.length).toBeGreaterThanOrEqual(8);
	await expect(page.getByText(/^On since/)).toBeVisible();
	return { secret, backup };
}
