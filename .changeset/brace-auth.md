---
'@brace-cms/cms': patch
---

API: sign-in now comes from the brace-auth library. An invite keeps its role in a JSON `data` column; databases are migrated when the server starts, and an older version can't add invites to a migrated database.
