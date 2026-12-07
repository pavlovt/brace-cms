---
'@brace-cms/cms': patch
---

API: an invite keeps its role in a JSON `data` column. Databases are migrated when the server starts; an older version can't add invites to a migrated database.
