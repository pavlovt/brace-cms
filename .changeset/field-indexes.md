---
"@brace-cms/cms": minor
---

`index: true` on a field indexes its value for `where` and `sort`. SQLite now runs with `synchronous = NORMAL` (`database.synchronous: 'full'` restores the old setting) and waits for a locked database.
