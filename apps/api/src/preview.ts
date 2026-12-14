import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const previewPrefix = 'bp_';
export const previewHours = 1;

export type PreviewTarget = { collection: string; id: string; site: string | null };
export type PreviewClaims = PreviewTarget & { exp: number };

const newSecret = () => randomBytes(32).toString('base64url');

/**
 * Preview tokens: signed, short-lived, and scoped to reading drafts of one `{ collection, id, site }`
 * entry (`bp_<base64url(json)>.<sig>`). Rotating `preview_secret` revokes all active tokens at once.
 */
export function createPreview(db: DatabaseSync) {
	// one secret per database, made on first use
	db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('preview_secret', ?)").run(newSecret());
	let secret = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string }).value;
	const signature = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');
	const upsertSecret = db.prepare(
		"INSERT INTO settings (key, value) VALUES ('preview_secret', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
	);

	return {
		issue({ collection, id, site }: PreviewTarget, now = Date.now()) {
			const exp = now + previewHours * 3600_000;
			const payload = Buffer.from(JSON.stringify({ collection, id, site, exp })).toString('base64url');
			return { token: `${previewPrefix}${payload}.${signature(payload)}`, expiresAt: new Date(exp).toISOString() };
		},
		/** Claims of a valid, unexpired scoped preview token, or null. */
		verify(token: string, now = Date.now()): PreviewClaims | null {
			if (typeof token !== 'string' || !token.startsWith(previewPrefix)) return null;
			const parts = token.slice(previewPrefix.length).split('.');
			if (parts.length !== 2) return null;
			const [payload, sig] = parts;
			if (!payload || !sig) return null;
			const expected = Buffer.from(signature(payload));
			const given = Buffer.from(sig);
			if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
			let parsed: unknown;
			try {
				parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
			} catch {
				return null;
			}
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
			const record = parsed as Record<string, unknown>;
			if (
				typeof record.collection !== 'string' ||
				!record.collection ||
				typeof record.id !== 'string' ||
				!record.id ||
				(record.site !== null && (typeof record.site !== 'string' || !record.site)) ||
				typeof record.exp !== 'number' ||
				!Number.isFinite(record.exp)
			) {
				return null;
			}
			if (!Number.isFinite(now) || record.exp <= now) return null;
			return {
				collection: record.collection,
				id: record.id,
				site: record.site,
				exp: record.exp,
			};
		},
		/** Replaces `preview_secret` in the database and in memory, revoking every earlier token. */
		rotate() {
			const next = newSecret();
			upsertSecret.run(next);
			secret = next;
		},
	};
}
