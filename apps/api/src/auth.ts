import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import { note } from './audit.ts';
import type { AuthEvent } from 'brace-auth/hono';

export {
	base32,
	bearer,
	emailSchema,
	hashPassword,
	hashToken,
	lockMinutes,
	maxFailures,
	totp,
	verifyPassword,
} from 'brace-auth';

/** Writes an event of the library's routers to the audit log. */
export const noteEvent = (c: Context, e: AuthEvent) =>
	note(c, {
		action: e.action,
		actor: e.actor,
		collection: e.realm,
		entryId: e.subjectId,
		details: e.details,
		always: e.always,
	});

export type User = { id: string; email: string; role: string };

/** Turns two-factor login off and forgets the secret and the backup codes. False when no user has the email. */
export function resetTwoFactor(db: DatabaseSync, email: string): boolean {
	const { changes } = db
		.prepare(
			'UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_step = NULL, backup_codes = NULL WHERE email = ?',
		)
		.run(email);
	return changes > 0;
}

/** The setting an admin turns on to require every user to log in with two factors. */
export const twoFactorRequiredKey = 'two_factor_required';
