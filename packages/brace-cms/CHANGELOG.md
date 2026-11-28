# brace-cms

## 0.1.1

### Patch Changes

- Admin users and login. The first visit to the admin creates the first admin account. Every API request except `/api/auth/*` now needs a session token (`Authorization: Bearer <token>`); after 5 failed logins an email is locked for 15 minutes.
