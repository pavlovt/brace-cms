# BraceML issues found by brace-cms

Each bug becomes a fixture in braceml's `spec/fixtures` before it is fixed. Bugs already
listed in braceml's `playground/BUGS.md` are only referenced here.

## Open

None.

## Fixed

Checked with `@braceml/svelte` 0.7.0:

- **Dotted component names** (playground bug 1): `Sidebar.Provider` compiles. The admin still
  imports the aliases (`SidebarProvider`, …).
- **No type-checking for templates** (playground bug 4): `braceml check` type-checks them.
- **`{@attach}`**: `div {@attach mount}` compiles. The rich text editor still uses `use:mount`.
- **Whitespace inside `<pre>`**: `pre > code '{source}'` prints on one line.
- **Svelte's attribute shorthand**: `FieldInput {field}` now suggests `field={field}`.
- **`> @render`**: `header > @render languages()` compiles.
