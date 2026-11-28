# BraceML issues found by brace-cms

Each bug becomes a fixture in braceml's `spec/fixtures` before it is fixed. Bugs already
listed in braceml's `playground/BUGS.md` are only referenced here.

## Seen again

- **Dotted component names (playground bug 1).** shadcn-svelte's docs write `Sidebar.Provider`,
  `Table.Row` and `AlertDialog.Content`. The admin imports the aliases (`SidebarProvider`,
  `TableRow`, …) instead.
- **No type-checking for templates (playground bug 4).** `svelte-check` reports one parse error
  per BraceML file (6 in the admin), so the admin has no `check` script yet. The `.ts` files
  are checked.

## Suggestions

### Svelte's attribute shorthand gets a misleading hint

```
FieldInput {field} value={v}
```

Svelte users write `{field}` for `field={field}`. BraceML reads `{` as a children block and
reports "Unknown element 'field'. Text and expressions must be quoted, e.g. '{field}'".
The error is correct, but quoting is the wrong fix here. When the block holds a single bare
identifier right after attributes, the hint could suggest `field={field}`.

### `>` doesn't accept `@render`

```
header class="flex justify-end p-4" > @render languages()
```

reports "Expected an element or text after '>'". `>` takes one child, and a snippet render
is a single child too, so this could be allowed. Found in 0.2's logged-out layout; it uses a
block instead.
