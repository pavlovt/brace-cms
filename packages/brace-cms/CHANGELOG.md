# brace-cms

## 0.1.2

### Patch Changes

- API keys, read-only or read-write and optionally limited to some collections, managed on a new API keys page in the admin. `access: { read: 'public' }` on a collection lets anyone read it without a key. The collection slugs `auth`, `keys`, `login`, `setup` and `backups` are now reserved.

## 0.1.1

### Patch Changes

- Admin users and login. The first visit to the admin creates the first admin account. Every API request except `/api/auth/*` now needs a session token (`Authorization: Bearer <token>`); after 5 failed logins an email is locked for 15 minutes.
