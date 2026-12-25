---
"@brace-cms/cms": minor
---

Sign-in: brace-auth 0.6.0 and Hino 0.29.0. A signed-in user can list and end their sessions and change their password (`/api/auth/sessions`, `/api/auth/password`). The database gets brace-auth's new tables and columns by itself at the next start; open sessions stay open.
