import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** What `?w=&h=&fit=&format=` asks of an image. */
export type VariantSpec = {
	width?: number;
	height?: number;
	/** `cover` fills the box, cropping around the focal point; `inside` fits within it. */
	fit: 'cover' | 'inside';
	format?: 'webp' | 'avif' | 'jpeg' | 'png';
};

export const maxDimension = 4000;
/** Maximum input image pixel count allowed on upload and passed to `sharp` (`limitInputPixels`). */
export const maxInputPixels = 50_000_000;
/** How many variants of one file are kept on disk; more are made but not kept. */
export const maxCachedVariants = 30;
/** Maximum number of concurrent Sharp variant jobs. */
export const maxConcurrentVariants = 2;

/** Thrown when an image exceeds `maxInputPixels`. */
export class ImageTooLarge extends Error {
	constructor() {
		super(`Image exceeds maximum ${maxInputPixels} pixels`);
	}
}

const formats = new Set(['webp', 'avif', 'jpeg', 'png']);
/** Images sharp can resize without losing anything that matters, such as animation. */
export const resizable = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

/**
 * Reads the variant asked for, undefined when nothing is, or a message when the query is wrong.
 * Sizes are whole pixels from 1 to 4000.
 */
export function parseVariant(query: Record<string, string | undefined>): VariantSpec | undefined | string {
	const { w, h, fit, format } = query;
	if (w === undefined && h === undefined && format === undefined) return undefined;
	const size = (value: string | undefined, name: string) => {
		if (value === undefined) return undefined;
		const n = Number(value);
		if (!Number.isInteger(n) || n < 1 || n > maxDimension)
			throw `${name} must be a whole number from 1 to ${maxDimension}`;
		return n;
	};
	try {
		if (fit !== undefined && fit !== 'cover' && fit !== 'inside') return 'fit must be cover or inside';
		if (format !== undefined && !formats.has(format)) return 'format must be webp, avif, jpeg or png';
		return {
			width: size(w, 'w'),
			height: size(h, 'h'),
			fit: fit === 'inside' || !(w && h) ? 'inside' : 'cover',
			format: format as VariantSpec['format'],
		};
	} catch (message) {
		return message as string;
	}
}

/** The cache file name of a variant, such as `800x600-cover.webp`. */
export const variantName = (spec: VariantSpec, ext: string) =>
	`${spec.width ?? 'auto'}x${spec.height ?? 'auto'}-${spec.fit}.${ext}`;

/**
 * For `cover`: cut the largest box of the target aspect ratio from the source around the focal
 * point (0 to 1 across and down), then resize that crop to the target box. Extracting before
 * resizing prevents extreme aspect ratios from allocating huge intermediate images.
 */
export function coverCrop(
	source: { width: number; height: number },
	box: { width: number; height: number },
	focal: { x: number; y: number },
) {
	const srcRatio = source.width / source.height;
	const boxRatio = box.width / box.height;
	const width =
		srcRatio > boxRatio ? Math.max(1, Math.min(source.width, Math.round(source.height * boxRatio))) : source.width;
	const height =
		srcRatio > boxRatio ? source.height : Math.max(1, Math.min(source.height, Math.round(source.width / boxRatio)));
	const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);
	return {
		extract: {
			left: clamp(Math.round(focal.x * source.width - width / 2), source.width - width),
			top: clamp(Math.round(focal.y * source.height - height / 2), source.height - height),
			width,
			height,
		},
		resize: { width: box.width, height: box.height },
	};
}

/** The part of sharp used here; sharp itself is optional and not a dependency. */
type Sharp = {
	(input: string | Buffer, options?: { limitInputPixels?: number | boolean }): SharpImage;
};
type SharpImage = {
	metadata(): Promise<{ width?: number; height?: number; orientation?: number }>;
	rotate(): SharpImage;
	resize(options: { width?: number; height?: number; fit?: string; withoutEnlargement?: boolean }): SharpImage;
	extract(region: { left: number; top: number; width: number; height: number }): SharpImage;
	toFormat(format: string): SharpImage;
	toFile(path: string): Promise<unknown>;
	toBuffer(): Promise<Buffer>;
};

let activeVariants = 0;
const variantQueue: (() => void)[] = [];
async function withVariantSlot<T>(fn: () => Promise<T>): Promise<T> {
	if (activeVariants < maxConcurrentVariants) {
		activeVariants++;
	} else {
		await new Promise<void>((resolve) => variantQueue.push(resolve));
	}
	try {
		return await fn();
	} finally {
		const next = variantQueue.shift();
		if (next) next();
		else activeVariants--;
	}
}

let sharp: Promise<Sharp | undefined> | undefined;
/** Loads sharp from the project that runs brace-cms, once. Undefined when it isn't installed. */
export function loadSharp(): Promise<Sharp | undefined> {
	// a name in a variable, so bundlers and TypeScript don't go looking for it
	const name = 'sharp';
	sharp ??= import(name).then(
		(module) => (module.default ?? module) as Sharp,
		() => {
			console.warn('brace-cms: images are served at their original size; run `npm install sharp` to resize them');
			return undefined;
		},
	);
	return sharp;
}

/**
 * Makes a variant of an image, kept in `cacheDir` unless that already holds too many. Returns
 * the file to send, or the bytes when it wasn't kept.
 */
export async function makeVariant(
	sharpFn: Sharp,
	source: { path: string; mimeType: string; focalX: number | null; focalY: number | null },
	spec: VariantSpec,
	cacheDir: string,
): Promise<{ path: string } | { bytes: Buffer; ext: string }> {
	const ext = spec.format ?? source.mimeType.split('/')[1];
	// where a cover variant is cut depends on the focal point, so a moved one is another file
	const focal =
		spec.fit === 'cover' && (source.focalX !== null || source.focalY !== null)
			? `-${source.focalX ?? 0.5}x${source.focalY ?? 0.5}`
			: '';
	const target = join(cacheDir, variantName(spec, ext).replace(`.${ext}`, `${focal}.${ext}`));
	if (existsSync(target)) return { path: target };

	return withVariantSlot(async () => {
		if (existsSync(target)) return { path: target };
		const sharpOpts = { limitInputPixels: maxInputPixels };
		// photos taken sideways are turned the right way up first, which swaps their sides
		const meta = await sharpFn(source.path, sharpOpts).metadata();
		const orientation = meta.orientation ?? 1;
		const turned = orientation >= 5 && orientation <= 8;
		const needsRotate = orientation >= 2 && orientation <= 8;
		const width = turned ? meta.height : meta.width;
		const height = turned ? meta.width : meta.height;
		if (width && height && width * height > maxInputPixels) throw new ImageTooLarge();

		let image: SharpImage;
		if (spec.fit === 'cover' && spec.width && spec.height && width && height) {
			const crop = coverCrop(
				{ width, height },
				{ width: spec.width, height: spec.height },
				{ x: source.focalX ?? 0.5, y: source.focalY ?? 0.5 },
			);
			// sharp runs pre-resize extract before EXIF rotate; materialize rotated pixels when orientation is 2..8
			const input = needsRotate ? await sharpFn(source.path, sharpOpts).rotate().toBuffer() : source.path;
			image = sharpFn(input, sharpOpts)
				.extract(crop.extract)
				.resize({ ...crop.resize, fit: 'fill' });
		} else {
			image = sharpFn(source.path, sharpOpts).rotate();
			if (spec.width || spec.height) {
				image = image.resize({ width: spec.width, height: spec.height, fit: 'inside', withoutEnlargement: true });
			}
		}
		image = image.toFormat(ext);

		mkdirSync(cacheDir, { recursive: true });
		const cached = readdirSync(cacheDir).filter((name) => !name.endsWith('.tmp')).length;
		if (cached >= maxCachedVariants) return { bytes: await image.toBuffer(), ext };
		// written aside with a unique temp name and renamed, so a request never reads half a file
		const partial = `${target}.${randomUUID()}.tmp`;
		try {
			await image.toFile(partial);
			renameSync(partial, target);
		} finally {
			rmSync(partial, { force: true });
		}
		return { path: target };
	});
}
