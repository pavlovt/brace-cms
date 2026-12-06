---
"@brace-cms/cms": minor
---

Published reads have an `ETag` and answer `If-None-Match` with `304`. `cache: { maxAge }` on a public collection sets `Cache-Control: public, max-age` for requests without a token.
