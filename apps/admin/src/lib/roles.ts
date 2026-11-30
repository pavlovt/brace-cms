import { m } from '#lib/paraglide/messages.js';

/** A role's name to show: the built-in ones translated, the config's by their label. */
export function roleLabel(role: string, roles: { name: string; label: string | null; builtIn: boolean }[]): string {
	const found = roles.find((r) => r.name === role);
	if (found?.builtIn) {
		if (role === 'admin') return m.role_admin();
		if (role === 'editor') return m.role_editor();
		if (role === 'author') return m.role_author();
	}
	return found?.label ?? role;
}
