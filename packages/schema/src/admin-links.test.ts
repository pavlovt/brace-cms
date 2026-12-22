import { describe, expect, it } from 'vitest';
import { type AdminLink, adminLinksFor, defineConfig, isLinkAddress, linkLabel } from './index.ts';

const define = (...links: unknown[]) =>
	defineConfig({
		collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
		roles: { packer: { collections: { posts: ['read'] } } },
		admin: { links: links as AdminLink[] },
	});
const link = (more: Record<string, unknown> = {}) => ({ label: 'Orders', url: '/orders', ...more });

describe('the address of an admin link', () => {
	it.each([
		'/',
		'/shop',
		'/shop/orders?tab=new&q=a%20b#top',
		'/%2F%2Fexample.com',
		'https://example.com',
		'https://ops.example.com:8443/shop?from=cms',
		'HTTPS://example.com/',
	])('takes %j', (url) => {
		expect(isLinkAddress(url)).toBe(true);
		expect(() => define(link({ url }))).not.toThrow();
	});

	it.each([
		'',
		'shop',
		'./shop',
		'../shop',
		'?q=1',
		'#top',
		// another host without a scheme, and the ways a browser can be made to read one
		'//evil.example',
		'/\\evil.example',
		'\\\\evil.example',
		'\\/evil.example',
		'/\t/evil.example',
		'/\n/evil.example',
		'/\r\n/evil.example',
		' //evil.example',
		' /shop',
		'/shop ',
		'/shop\u0000',
		'/sh\u00a0op',
		// other schemes
		'javascript:alert(1)',
		'JavaScript:alert(1)',
		'java\tscript:alert(1)',
		' javascript:alert(1)',
		'data:text/html,<script>alert(1)</script>',
		'vbscript:msgbox(1)',
		'file:///etc/passwd',
		'mailto:someone@example.com',
		'ftp://example.com',
		'blob:https://example.com/x',
		'http://example.com',
		// an https: URL that a browser reads differently, or that holds a sign-in
		'https:example.com',
		'https:/example.com',
		'https:///example.com',
		'https:\\\\example.com',
		'https://',
		'https://exa mple.com',
		'https://user:secret@example.com',
		'https://example.com@evil.example',
	])('refuses %j', (url) => {
		expect(isLinkAddress(url)).toBe(false);
		expect(() => define(link({ url }))).toThrow(/admin\.links\[0\]: url must be/);
	});

	it('refuses what is not a text', () => {
		for (const url of [undefined, null, 42, ['/shop'], { toString: () => '/shop' }]) {
			expect(() => define(link({ url }))).toThrow(/url must be/);
		}
	});
});

describe('admin.links', () => {
	it('takes a label per language, roles of the config and a new tab', () => {
		const label = { en: 'Orders', bg: 'Поръчки', 'pt-BR': 'Pedidos' };
		expect(() => define(link({ label, roles: ['admin', 'packer'], newTab: true }), link())).not.toThrow();
	});

	it('refuses a label without text', () => {
		for (const label of [undefined, '', '  ', 7, {}, ['Orders']]) {
			expect(() => define(link({ label }))).toThrow(/label must be/);
		}
		expect(() => define(link({ label: { en: '' } }))).toThrow(/the label for "en" is empty/);
		expect(() => define(link({ label: { english: 'Orders' } }))).toThrow(/not a language code/);
		for (const label of [{ constructor: 'x' }, JSON.parse('{"__proto__":"x"}')]) {
			expect(() => define(link({ label }))).toThrow(/not a language code/);
		}
	});

	it('refuses roles that nobody has', () => {
		for (const role of ['editr', 'constructor', '__proto__']) {
			expect(() => define(link({ roles: [role] }))).toThrow(`unknown role "${role}"`);
		}
		expect(() => define(link({ roles: [] }))).toThrow(/at least one role/);
		// a text has `includes` too, and would match part of a name
		expect(() => define(link({ roles: 'admin' }))).toThrow(/at least one role/);
	});

	it('refuses a list or a newTab of the wrong kind', () => {
		expect(() => defineConfig({ collections: [], admin: { links: link() as never } })).toThrow(/must be a list/);
		expect(() => define(link({ newTab: 'yes' }))).toThrow(/newTab/);
		expect(() => define(link(), link({ url: 'shop' }))).toThrow(/admin\.links\[1\]/);
	});
});

describe('adminLinksFor', () => {
	const links: AdminLink[] = [
		{ label: 'Everyone', url: '/a' },
		{ label: 'Packers', url: '/b', roles: ['packer'], newTab: true },
		{ label: 'Admins', url: '/c', roles: ['admin'] },
	];
	const seen = (role: string) => adminLinksFor(links, role).map((l) => l.url);

	it('gives a role the links that name it and those for everyone, in order', () => {
		expect(seen('packer')).toEqual(['/a', '/b']);
		expect(seen('admin')).toEqual(['/a', '/c']);
		expect(seen('editor')).toEqual(['/a']);
		expect(seen('constructor')).toEqual(['/a']);
		expect(adminLinksFor(undefined, 'admin')).toEqual([]);
	});

	it('leaves the lists of roles out', () => {
		expect(adminLinksFor(links, 'packer')).toEqual([
			{ label: 'Everyone', url: '/a' },
			{ label: 'Packers', url: '/b', newTab: true },
		]);
	});
});

describe('linkLabel', () => {
	const label = { bg: 'Поръчки', en: 'Orders', pt: 'Pedidos' };

	it('is the text of the language, of its base, of English or the first', () => {
		expect(linkLabel('Orders', 'bg')).toBe('Orders');
		expect(linkLabel(label, 'bg')).toBe('Поръчки');
		expect(linkLabel(label, 'pt-BR')).toBe('Pedidos');
		expect(linkLabel(label, 'ar')).toBe('Orders');
		expect(linkLabel({ bg: 'Поръчки', de: 'Bestellungen' }, 'ar')).toBe('Поръчки');
		expect(linkLabel(label, 'constructor')).toBe('Orders');
	});
});
