import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { coverCrop, ImageTooLarge, makeVariant, maxCachedVariants } from './variants.ts';

/** Minimal PNG header with arbitrary dimensions for testing upload pixel limits. */
function png(width: number, height: number) {
	const buf = Buffer.alloc(24);
	buf.writeUInt32BE(0x89504e47, 0);
	buf.write('IHDR', 12, 'ascii');
	buf.writeUInt32BE(width, 16);
	buf.writeUInt32BE(height, 20);
	return buf;
}

/** Minimal JPEG with 0xFF fill bytes before SOF0. */
function jpegWithFillBytes(width: number, height: number) {
	const buf = Buffer.alloc(16);
	buf[0] = 0xff;
	buf[1] = 0xd8;
	buf[2] = 0xff;
	buf[3] = 0xff; // fill byte
	buf[4] = 0xc0; // SOF0
	buf.writeUInt16BE(11, 5); // segment length
	buf[7] = 8; // precision
	buf.writeUInt16BE(height, 8);
	buf.writeUInt16BE(width, 10);
	return buf;
}

describe('WP-05 sharp hardening', () => {
	it('rejects uploaded images exceeding the pixel ceiling with 413', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-px-'));
		try {
			const app = await createApp({
				config: defineConfig({ collections: [] }),
				db: openDb(':memory:'),
				uploadsDir: dir,
			});
			const setup = await app.request('/api/auth/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email: 'admin@example.test', password: 'correct horse' }),
			});
			const token = ((await setup.json()) as { token: string }).token;

			const form = new FormData();
			// 10000 x 10000 = 100,000,000 pixels > 50,000,000 ceiling
			form.set('file', new File([new Uint8Array(png(10_000, 10_000))], 'bomb.png', { type: 'image/png' }));
			const res = await app.request('/api/media', {
				method: 'POST',
				body: form,
				headers: { authorization: `Bearer ${token}` },
			});
			expect(res.status).toBe(413);

			// JPEG with 0xFF fill bytes exceeding pixel ceiling must also be rejected with 413
			const jpgForm = new FormData();
			jpgForm.set(
				'file',
				new File([new Uint8Array(jpegWithFillBytes(10_000, 10_000))], 'bomb.jpg', { type: 'image/jpeg' }),
			);
			expect(
				(
					await app.request('/api/media', {
						method: 'POST',
						body: jpgForm,
						headers: { authorization: `Bearer ${token}` },
					})
				).status,
			).toBe(413);

			// 0x0 raster image must be rejected with 400
			const zeroForm = new FormData();
			zeroForm.set('file', new File([new Uint8Array(png(0, 0))], 'zero.png', { type: 'image/png' }));
			expect(
				(
					await app.request('/api/media', {
						method: 'POST',
						body: zeroForm,
						headers: { authorization: `Bearer ${token}` },
					})
				).status,
			).toBe(400);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('coverCrop extracts in source coordinates so extreme aspect ratios never explode intermediate dimensions', () => {
		const extremeWide = coverCrop({ width: 16_000, height: 1 }, { width: 4000, height: 4000 }, { x: 0.5, y: 0.5 });
		expect(extremeWide.resize.width).toBeLessThanOrEqual(4000);
		expect(extremeWide.resize.height).toBeLessThanOrEqual(4000);
		expect(extremeWide.extract.width).toBeGreaterThanOrEqual(1);
		expect(extremeWide.extract.width).toBeLessThanOrEqual(16_000);
		expect(extremeWide.extract.height).toBe(1);
		expect(extremeWide.extract.left + extremeWide.extract.width).toBeLessThanOrEqual(16_000);

		const extremeTall = coverCrop({ width: 1, height: 16_000 }, { width: 4000, height: 4000 }, { x: 0.5, y: 0.75 });
		expect(extremeTall.resize.width).toBeLessThanOrEqual(4000);
		expect(extremeTall.resize.height).toBeLessThanOrEqual(4000);
		expect(extremeTall.extract.width).toBe(1);
		expect(extremeTall.extract.height).toBeGreaterThanOrEqual(1);
		expect(extremeTall.extract.top + extremeTall.extract.height).toBeLessThanOrEqual(16_000);
	});

	it('passes limitInputPixels, extracts before resize, enforces concurrency cap, and cleans up failed .tmp files', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-var-'));
		try {
			const calls: { options: unknown; ops: string[] }[] = [];
			let inFlight = 0;
			let maxInFlight = 0;
			let shouldFailWrite = false;

			const fakeSharp = ((_input: unknown, options?: unknown) => {
				const ops: string[] = [];
				calls.push({ options, ops });
				const api = {
					async metadata() {
						inFlight++;
						maxInFlight = Math.max(maxInFlight, inFlight);
						await new Promise((r) => setTimeout(r, 15));
						inFlight--;
						return { width: 16_000, height: 1, orientation: 1 };
					},
					rotate() {
						ops.push('rotate');
						return api;
					},
					extract(region: { left: number; top: number; width: number; height: number }) {
						ops.push(`extract:${region.width}x${region.height}`);
						return api;
					},
					resize(opts: { width?: number; height?: number }) {
						ops.push(`resize:${opts.width}x${opts.height}`);
						return api;
					},
					toFormat(fmt: string) {
						ops.push(`format:${fmt}`);
						return api;
					},
					async toFile(path: string) {
						inFlight++;
						maxInFlight = Math.max(maxInFlight, inFlight);
						writeFileSync(path, 'partial');
						await new Promise((r) => setTimeout(r, 15));
						inFlight--;
						if (shouldFailWrite) throw new Error('disk full');
					},
					async toBuffer() {
						return Buffer.from('buf');
					},
				};
				return api;
			}) as unknown as Parameters<typeof makeVariant>[0];

			// 1. Concurrency cap: launch 5 distinct variants simultaneously, max concurrency must be <= 2
			await Promise.all(
				[100, 200, 300, 400, 500].map((w) =>
					makeVariant(
						fakeSharp,
						{ path: join(dir, 'src.png'), mimeType: 'image/png', focalX: 0.5, focalY: 0.5 },
						{ width: w, height: w, fit: 'cover', format: 'webp' },
						dir,
					),
				),
			);
			expect(maxInFlight).toBeLessThanOrEqual(2);
			// Every sharp() call received limitInputPixels
			for (const call of calls) {
				expect(call.options).toMatchObject({ limitInputPixels: expect.any(Number) });
			}
			// Extract ran before resize
			const transformCall = calls.find((c) => c.ops.some((o) => o.startsWith('extract:')));
			expect(transformCall).toBeDefined();
			expect(transformCall!.ops.findIndex((o) => o.startsWith('extract:'))).toBeLessThan(
				transformCall!.ops.findIndex((o) => o.startsWith('resize:')),
			);

			// 2. Failed writes unlink their .tmp file and do not count against maxCachedVariants
			const failDir = mkdtempSync(join(tmpdir(), 'brace-cms-fail-'));
			try {
				shouldFailWrite = true;
				await expect(
					makeVariant(
						fakeSharp,
						{ path: join(dir, 'src.png'), mimeType: 'image/png', focalX: null, focalY: null },
						{ width: 50, height: 50, fit: 'cover', format: 'webp' },
						failDir,
					),
				).rejects.toThrow('disk full');
				expect(readdirSync(failDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

				// Stray .tmp files must not count toward maxCachedVariants
				for (let i = 0; i < maxCachedVariants; i++) writeFileSync(join(failDir, `stray-${i}.tmp`), 'x');
				shouldFailWrite = false;
				const ok = await makeVariant(
					fakeSharp,
					{ path: join(dir, 'src.png'), mimeType: 'image/png', focalX: null, focalY: null },
					{ width: 60, height: 60, fit: 'cover', format: 'webp' },
					failDir,
				);
				expect('path' in ok && existsSync(ok.path)).toBe(true);
			} finally {
				rmSync(failDir, { recursive: true, force: true });
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('handles EXIF orientation > 1 before extract, rejects oversized metadata, and recovers semaphore after errors', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-exif-'));
		try {
			const inputs: unknown[] = [];
			const extracted: { left: number; top: number; width: number; height: number }[] = [];
			let mode: 'exif6' | 'huge' | 'throw' = 'exif6';

			const fakeSharp = ((input: unknown, _options?: unknown) => {
				inputs.push(input);
				const api = {
					async metadata() {
						if (mode === 'huge') return { width: 10_000, height: 10_000, orientation: 1 };
						if (mode === 'throw') throw new Error('corrupt');
						return { width: 2000, height: 1000, orientation: 6 };
					},
					rotate() {
						return api;
					},
					extract(region: { left: number; top: number; width: number; height: number }) {
						extracted.push(region);
						return api;
					},
					resize() {
						return api;
					},
					toFormat() {
						return api;
					},
					async toFile(path: string) {
						writeFileSync(path, 'ok');
					},
					async toBuffer() {
						return Buffer.from('rotated-pixels');
					},
				};
				return api;
			}) as unknown as Parameters<typeof makeVariant>[0];

			// EXIF orientation 6 swaps 2000x1000 -> 1000x2000 and materializes rotated buffer before extract
			await makeVariant(
				fakeSharp,
				{ path: join(dir, 'exif.jpg'), mimeType: 'image/jpeg', focalX: 0.5, focalY: 0.5 },
				{ width: 500, height: 500, fit: 'cover', format: 'webp' },
				dir,
			);
			expect(extracted[0]).toEqual({ left: 0, top: 500, width: 1000, height: 1000 });
			expect(Buffer.isBuffer(inputs.at(-1))).toBe(true);

			// Oversized metadata throws ImageTooLarge
			mode = 'huge';
			await expect(
				makeVariant(
					fakeSharp,
					{ path: join(dir, 'huge.jpg'), mimeType: 'image/jpeg', focalX: null, focalY: null },
					{ width: 100, height: 100, fit: 'cover', format: 'webp' },
					dir,
				),
			).rejects.toBeInstanceOf(ImageTooLarge);

			// Semaphore does not deadlock after errors
			mode = 'throw';
			await Promise.allSettled(
				[1, 2, 3, 4].map((w) =>
					makeVariant(
						fakeSharp,
						{ path: join(dir, 'bad.jpg'), mimeType: 'image/jpeg', focalX: null, focalY: null },
						{ width: w, height: w, fit: 'cover', format: 'webp' },
						dir,
					),
				),
			);
			mode = 'exif6';
			const recovered = await makeVariant(
				fakeSharp,
				{ path: join(dir, 'exif.jpg'), mimeType: 'image/jpeg', focalX: 0.5, focalY: 0.5 },
				{ width: 250, height: 250, fit: 'cover', format: 'webp' },
				dir,
			);
			expect('path' in recovered && existsSync(recovered.path)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('a cover variant', () => {
	it('is cut again when the focal point of the file moves', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-focal-'));
		const cuts: number[] = [];
		const chain = (): any => ({
			rotate: () => chain(),
			extract: (region: { left: number }) => {
				cuts.push(region.left);
				return chain();
			},
			resize: () => chain(),
			toFormat: () => chain(),
			toFile: async (path: string) => writeFileSync(path, 'x'),
			toBuffer: async () => Buffer.from('x'),
			metadata: async () => ({ width: 1000, height: 500 }),
		});
		const sharp = (() => chain()) as unknown as Parameters<typeof makeVariant>[0];
		const spec = { width: 200, height: 200, fit: 'cover' as const, format: 'webp' as const };
		const source = { path: join(dir, 'a.jpg'), mimeType: 'image/jpeg', focalX: 0, focalY: 0.5 };
		for (const focalX of [0, 0, 1]) await makeVariant(sharp, { ...source, focalX }, spec, join(dir, 'cache'));
		rmSync(dir, { recursive: true, force: true });
		expect(cuts).toHaveLength(2);
		expect(cuts[1]).toBeGreaterThan(cuts[0]);
	});
});
