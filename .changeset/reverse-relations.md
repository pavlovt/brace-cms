---
"@brace-cms/cms": minor
---

Reverse relations: `GET /api/:collection/:id/references` and a "Used in" list in the admin. Deleting an entry that others point to now answers `409 referenced` unless `?force=1`.
