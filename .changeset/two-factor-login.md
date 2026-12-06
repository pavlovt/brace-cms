---
"@brace-cms/cms": minor
---

Two-factor login: users can turn on a 6-digit code from an authenticator app (scanned from a QR code, with single-use backup codes) under Account. Admins can require it of everyone and reset it for a user, and `brace-cms reset-two-factor <email>` recovers a locked-out admin. `account` is now a reserved collection slug.
