import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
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
/** How many variants of one file are kept on disk; more are made but not kept. */
export const maxCachedVariants = 30;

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
		if (!Number.isInteger(n) || n < 1 || n > maxDimension) throw `${name} must be a whole number from 1 to ${maxDimension}`;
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
 * For `cover`: scale the image to just fill the box, then cut the box out around the focal
 * point (0 to 1 across and down), kept inside the scaled image.
 */
export function coverCrop(
	source: { width: number; height: number },
	box: { width: number; height: number },
	focal: { x: number; y: number },
) {
	const scale = Math.max(box.width / source.width, box.height / source.height);
	const width = Math.max(box.width, Math.round(source.width * scale));
	const height = Math.max(box.height, Math.round(source.height * scale));
	const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);
	return {
		resize: { width, height },
		extract: {
			left: clamp(Math.round(focal.x * width - box.width / 2), width - box.width),
			top: clamp(Math.round(focal.y * height - box.height / 2), height - box.height),
			width: box.width,
			height: box.height,
		},
	};
}

/** The part of sharp used here; sharp itself is optional and not a dependency. */
type Sharp = {
	(input: string): SharpImage;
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
	const target = join(cacheDir, variantName(spec, ext));
	if (existsSync(target)) return { path: target };

	// photos taken sideways are turned the right way up first, which swaps their sides
	const meta = await sharpFn(source.path).metadata();
	const turned = (meta.orientation ?? 1) >= 5;
	const width = turned ? meta.height : meta.width;
	const height = turned ? meta.width : meta.height;
	let image = sharpFn(source.path).rotate();
	if (spec.fit === 'cover' && spec.width && spec.height && width && height) {
		const crop = coverCrop(
			{ width, height },
			{ width: spec.width, height: spec.height },
			{ x: source.focalX ?? 0.5, y: source.focalY ?? 0.5 },
		);
		image = image.resize(crop.resize).extract(crop.extract);
	} else if (spec.width || spec.height) {
		image = image.resize({ width: spec.width, height: spec.height, fit: 'inside', withoutEnlargement: true });
	}
	image = image.toFormat(ext);

	mkdirSync(cacheDir, { recursive: true });
	if (readdirSync(cacheDir).length >= maxCachedVariants) return { bytes: await image.toBuffer(), ext };
	// written aside and renamed, so a request never reads half a file
	const partial = `${target}.${process.pid}.${Date.now()}.tmp`;
	await image.toFile(partial);
	renameSync(partial, target);
	return { path: target };
}
