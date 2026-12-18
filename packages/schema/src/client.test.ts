import { describe, expect, expectTypeOf, it } from 'vitest';
import { CmsError, createClient, type SchemaShape } from './client.ts';

type Typed = SchemaShape & {
	locale: 'en' | 'bg';
	site: 'main' | 'shop';
	flags: { newCheckout: boolean; banner: string; perPage: number; layout: unknown };
};
type Plain = SchemaShape & { locale: never; site: never };

const answer = (status: number, body: unknown) => Response.json(body, { status });

/** A fetch that remembers its calls and answers each with `reply`. */
const mock = (reply: () => Response) => {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetch = async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return reply();
	};
	return { calls, fetch };
};

describe('readFlags', () => {
	it('gets /api/flags with the site, the locale and the token', async () => {
		const { calls, fetch } = mock(() => answer(200, { flags: { newCheckout: true, banner: 'Hi' } }));
		const cms = createClient<Typed>({ url: 'https://cms.test//', token: 'k', locale: 'en', fetch });
		const flags = await cms.readFlags({ site: 'shop' });
		expect(flags).toEqual({ newCheckout: true, banner: 'Hi' });
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe('https://cms.test/api/flags?locale=en&site=shop');
		expect(calls[0]!.init?.headers).toEqual({ authorization: 'Bearer k' });
	});

	it('lets a call override the locale, and sends no query or token when there are none', async () => {
		const { calls, fetch } = mock(() => answer(200, { flags: {} }));
		const cms = createClient<Typed>({ url: 'https://cms.test', locale: 'en', fetch });
		await cms.readFlags({ locale: 'bg' });
		await createClient<Plain>({ url: 'https://cms.test', fetch }).readFlags();
		expect(calls.map((call) => call.url)).toEqual([
			'https://cms.test/api/flags?locale=bg',
			'https://cms.test/api/flags',
		]);
		expect(calls[1]!.init?.headers).toEqual({});
	});

	it('passes the signal and extra headers on', async () => {
		const { calls, fetch } = mock(() => answer(200, { flags: {} }));
		const controller = new AbortController();
		await createClient<Plain>({ url: 'https://cms.test', token: 'k', fetch }).readFlags({
			signal: controller.signal,
			headers: { 'x-trace': '1', authorization: 'not this' },
		});
		expect(calls[0]!.init?.signal).toBe(controller.signal);
		expect(calls[0]!.init?.headers).toEqual({ 'x-trace': '1', authorization: 'Bearer k' });
	});

	it('throws a CmsError for an answer that is not the flags', async () => {
		const { fetch } = mock(() => answer(404, { error: 'not_found' }));
		const cms = createClient<Typed>({ url: 'https://cms.test', fetch });
		const error = await cms.readFlags().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CmsError);
		expect(error).toMatchObject({ status: 404, error: 'not_found' });
		const broken = mock(() => new Response('<html>', { status: 200 }));
		await expect(createClient<Typed>({ url: 'https://cms.test', fetch: broken.fetch }).readFlags()).rejects.toThrow(
			CmsError,
		);
	});

	it('does not take over a collection called flags', async () => {
		const { calls, fetch } = mock(() => answer(200, { docs: [], total: 0, page: 1, limit: 20, next: null }));
		const cms = createClient<SchemaShape>({ url: 'https://cms.test', fetch });
		await (cms as unknown as Record<string, { list(): Promise<unknown> }>).flags!.list();
		expect(calls[0]!.url).toBe('https://cms.test/api/flags');
	});

	it('is typed from the shape', async () => {
		const cms = createClient<Typed>({ url: 'https://cms.test', fetch: async () => answer(200, { flags: {} }) });
		const flags = await cms.readFlags();
		expectTypeOf(flags.newCheckout).toEqualTypeOf<boolean | undefined>();
		expectTypeOf(flags.banner).toEqualTypeOf<string | undefined>();
		expectTypeOf(flags.perPage).toEqualTypeOf<number | undefined>();
		expectTypeOf(flags.layout).toEqualTypeOf<unknown>();
		// a key the shape doesn't know is unknown
		expectTypeOf(flags.other).toEqualTypeOf<unknown>();
		expectTypeOf(cms.readFlags)
			.parameter(0)
			.toEqualTypeOf<
				| { site?: 'main' | 'shop'; locale?: 'en' | 'bg'; signal?: AbortSignal; headers?: Record<string, string> }
				| undefined
			>();

		const plain = createClient<Plain>({ url: 'https://cms.test', fetch: async () => answer(200, { flags: {} }) });
		expectTypeOf((await plain.readFlags()).anything).toEqualTypeOf<unknown>();
	});
});
