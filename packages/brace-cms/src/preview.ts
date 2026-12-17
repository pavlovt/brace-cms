/** What the admin sends to a site in live preview: the entry as it is in the editor, unsaved. */
export type PreviewUpdate = { collection: string; id: string; doc: Record<string, unknown>; locale?: string };

/**
 * Live preview, for a page of your site that the admin shows next to the editor. Calls
 * `callback` with the entry each time it changes in the editor, before it is saved. Messages from
 * any origin other than `adminOrigin` are ignored. Returns a function that stops listening.
 *
 * Relations and uploads arrive as ids, as the editor holds them; read them with the preview
 * token (see `previewToken`) if the page needs them. With localisation, `doc` holds each
 * localized field's value in `locale`, the language being edited, falling back to the default.
 *
 * ```ts
 * import { onPreview } from '@brace-cms/cms';
 * onPreview('https://cms.example.com', ({ doc }) => (post = doc));
 * ```
 */
export function onPreview(adminOrigin: string, callback: (update: PreviewUpdate) => void): () => void {
	if (typeof window === 'undefined' || window.parent === window) return () => {};
	const origin = new URL(adminOrigin).origin;
	const listener = (event: MessageEvent) => {
		if (event.origin !== origin || event.source !== window.parent) return;
		const data = event.data as { type?: unknown } & Partial<PreviewUpdate>;
		if (data?.type !== 'brace-cms:preview' || typeof data.doc !== 'object' || data.doc === null) return;
		callback({
			collection: String(data.collection),
			id: String(data.id),
			doc: data.doc,
			locale: typeof data.locale === 'string' ? data.locale : undefined,
		});
	};
	window.addEventListener('message', listener);
	// asks the editor for the entry as it is now, so the page doesn't wait for the next change
	window.parent.postMessage({ type: 'brace-cms:ready' }, origin);
	return () => window.removeEventListener('message', listener);
}

/**
 * The preview token in a page's address (`?preview=bp_…`), or null. A preview link carries one;
 * send it as `Authorization: Bearer <token>` with `?draft=1` to read drafts for an hour.
 */
export function previewToken(
	url: string | URL = typeof location === 'undefined' ? 'http://x/' : location.href,
): string | null {
	const token = new URL(url).searchParams.get('preview');
	return token?.startsWith('bp_') ? token : null;
}
