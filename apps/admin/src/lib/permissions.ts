import type { Action, Permissions } from '@brace-cms/schema';

/**
 * Whether the user may do `action` in a collection, to this entry if one is given: the same
 * rule the API applies, used to hide what would be refused.
 */
export function can(
	perms: Permissions | null,
	userId: string | undefined,
	collection: string,
	action: Action,
	doc?: Record<string, unknown> | null,
): boolean {
	const allowance = perms?.collections[collection]?.[action] ?? false;
	if (allowance !== 'own') return allowance;
	return !!doc && doc.createdBy === userId && (action !== 'delete' || doc.status === 'draft');
}
