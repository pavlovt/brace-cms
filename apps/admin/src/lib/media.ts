import { resolve } from '$app/paths';

/** A file in the media library, as the API returns it. */
export type MediaItem = {
	id: string;
	filename: string;
	mimeType: string;
	size: number;
	width: number | null;
	height: number | null;
	alt: string | null;
	focalX: number | null;
	focalY: number | null;
	url: string;
	createdAt: string;
	/** The site the file belongs to; null when shared by all sites, and without sites. */
	site: string | null;
	folder: string | null;
	tags: string[];
	/** A private file's `url` is a signed link, which stops working after an hour or two. */
	private: boolean;
};

export type MediaList = { docs: MediaItem[]; total: number; page: number; limit: number };

export const isImage = (item: MediaItem) => item.mimeType.startsWith('image/');

/** The address of a size of an image, as `w=400`: a private file's address already has a query. */
export const variantUrl = (url: string, query: string) => `${url}${url.includes('?') ? '&' : '?'}${query}`;

/** Uploads one file through the admin, which adds the session token. */
export async function uploadFile(file: File, shared = false, folder = '', isPrivate = false): Promise<MediaItem> {
	const form = new FormData();
	form.set('file', file);
	if (shared) form.set('shared', '1');
	if (isPrivate) form.set('private', '1');
	if (folder) form.set('folder', folder);
	const res = await fetch(resolve('/media/upload'), { method: 'POST', body: form });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw Object.assign(new Error(body.issues?.file?.[0] ?? `HTTP ${res.status}`), { status: res.status });
	return body as MediaItem;
}

/** Lists files: `q`, `type` (like `image/*`), `ids` (comma-separated), `private` (`1` or `0`), `page`. */
export async function listMedia(params: Record<string, string>): Promise<MediaList> {
	const res = await fetch(`${resolve('/media/items')}?${new URLSearchParams(params)}`);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return res.json();
}

/** A size such as "340 KB" or "2.1 MB". */
export function formatSize(bytes: number, locale: string): string {
	const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit++;
	}
	return new Intl.NumberFormat(locale, {
		style: 'unit',
		unit: units[unit],
		// "272 byte" is how the short form reads; "272 bytes" is plainer, and the rest stay short ("384 kB")
		unitDisplay: unit === 0 ? 'long' : 'short',
		maximumFractionDigits: unit < 2 ? 0 : 1,
	}).format(size);
}
