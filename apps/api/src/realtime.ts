import type { HookOperation } from '@brace-cms/schema';
import type { Row } from './db.ts';

/** A change to an entry that stayed. */
export type ChangeEvent = {
	collection: string;
	id: string;
	site: string | null;
	operation: HookOperation | 'delete';
	/** The entry after the change; undefined once deleted. */
	row: Row | undefined;
	/** Whether the published copy was written or removed. */
	published: boolean;
	/** Whether there was a published copy before the change. */
	wasPublished: boolean;
};

/** The listeners of entry changes, in this process only. */
export function createRealtime() {
	const listeners = new Set<(event: ChangeEvent) => void>();
	return {
		emit(event: ChangeEvent) {
			for (const listener of listeners) {
				// a listener that fails must not fail the change it is told about
				try {
					listener(event);
				} catch (e) {
					console.error('brace-cms: a change could not be sent:', e);
				}
			}
		},
		listen(listener: (event: ChangeEvent) => void) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		get size() {
			return listeners.size;
		},
	};
}
