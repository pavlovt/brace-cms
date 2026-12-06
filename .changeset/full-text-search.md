---
"@brace-cms/cms": minor
---

Full-text search: `?search=words` on lists looks through text, textarea and rich text with SQLite FTS5, best matches first. It reads the published copy unless `draft=1`, follows the locale and site, and never looks in fields with a read rule.
