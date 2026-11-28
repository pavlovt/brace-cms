import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const previewPrefix = 'bp_';
export const previewHours = 1;

/**
 * Preview tokens: signed, short-lived, and only for reading drafts. A token is
 * `bp_<expiry>.<signature>`; nothing is stored per token, so it can't be revoked, only expire.
 */
export function createPreview(db: DatabaseSync) {
	// one secret per database, made on first use
	db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('preview_secret', ?)").run(randomBytes(32).toString('base64url'));
	const secret = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string }).value;
	const signature = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');

	return {
		issue(now = Date.now()) {
			const expires = now + previewHours * 3600_000;
			const payload = String(expires);
			return { token: `${previewPrefix}${payload}.${signature(payload)}`, expiresAt: new Date(expires).toISOString() };
		},
		/** Whether a token was made here and hasn't expired. */
		verify(token: string, now = Date.now()): boolean {
			const [payload, sig] = token.slice(previewPrefix.length).split('.');
			if (!payload || !sig) return false;
			const expected = Buffer.from(signature(payload));
			const given = Buffer.from(sig);
			return given.length === expected.length && timingSafeEqual(given, expected) && Number(payload) > now;
		},
	};
}
