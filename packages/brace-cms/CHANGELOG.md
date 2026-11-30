# brace-cms

## 0.4.6

### Patch Changes

- Audit log: every change, with who made it, when, what it touched and the address and browser it came from, including logins and failed logins. Admins read it under **Audit log**, or per entry from the editor's **Activity** link. Rows are kept for `audit: { days }` (365 by default); `trustProxy: true` trusts `X-Forwarded-For` behind your own proxy. `audit` is now a reserved collection slug.

## 0.4.5

### Patch Changes

- Review workflow: a collection's `workflow` lists stages such as draft, in review and approved, with the roles that may move entries into each. Entries can be published only at the publish stage and go back to the first stage when they are; schedules and releases check the stage too. The admin shows the stage, moves entries, and filters lists by stage. `stage` is now a reserved field name, and `entry.stage` a webhook event.

## 0.4.4

### Patch Changes

- Access rules: functions in a collection's `access` (`read`, `create`, `update`, `delete`, `publish`) and a top-level field's `access` (`read`, `update`) narrow what roles and API keys may do. Fields a caller can't read are left out of every response, and values sent for fields it can't change are ignored. `GET /api/:collection/:id/access` says what the caller may do with an entry, and the admin hides what the rules refuse.

## 0.4.3

### Patch Changes

- 9c67fdb: The admin uses BraceML 0.5.0. The label of a required array or blocks field keeps its space before the `*`.
- Users and roles: admins invite people by link under **Users**, as admin, editor (all content, no settings) or author (their own drafts, no publishing), or as a role of your own from `roles` in the config. Users from before become admins. `users`, `invite` and the field name `createdBy` are now reserved.

## 0.4.2

### Patch Changes

- The admin's side panels (History, the file picker, and a file's details) are as wide as intended; the Sheet's own width rule had kept them narrow, cutting off the History diff.

## 0.4.1

### Patch Changes

- The README is now a short introduction that links to the new documentation site, https://pavlovt.github.io/brace-cms/, where the guides and the API reference are.

## 0.4.0

### Minor Changes

- Preview links and live preview: a `preview` function on a collection gives the editor a Preview button, with a signed token that reads drafts for an hour, and a Live preview pane that sends each change to the site; `onPreview` and `previewToken` in `brace-cms` are the site's side. This completes 0.4, "Publishing workflow": version history, autosave, webhooks, scheduling, releases and preview.

## 0.3.5

### Patch Changes

- Releases: group publishes and unpublishes of several entries and run them together in one transaction, now or at a scheduled time, with a `release.publish` webhook. The admin has Releases pages and "Add to release" in the editor. `releases` is now a reserved slug.

## 0.3.4

### Patch Changes

- Scheduled publishing: publish or unpublish an entry at a set time, from a Schedule box in the editor or `/schedule` in the API. Items run on time, or at startup if the server was down. `schedules` is now a reserved slug.

## 0.3.3

### Patch Changes

- Webhooks: on publish, unpublish and delete, signed with HMAC-SHA256, retried for about two and a half hours, with a delivery log, Resend and Send a test in a new Webhooks page. `webhooks` is now a reserved slug.

## 0.3.2

### Patch Changes

- Autosave: the editor saves the draft two seconds after you stop typing and shows whether it worked. `PATCH …?autosave=1` marks the version as an autosave, and autosaves by the same person within 10 minutes share one version.

## 0.3.1

### Patch Changes

- Version history: every save, publish and restore keeps a copy of the entry with who made it, up to `versions.max` (100) per entry. The editor has a History panel with a word-level diff and Restore, and the API has `/versions` endpoints.

## 0.3.0

### Minor Changes

- Blocks: a `blocks` field holds an ordered list of typed blocks, each with its own fields, reordered in the admin by dragging. Array rows can be dragged too. This completes 0.3, "Richer content": more field types, unique fields and custom validation, groups, arrays and conditional fields, singletons, the media library with resized images, rich text and blocks.

## 0.2.6

### Patch Changes

- Rich text: a `richText` field stored as a checked document tree, edited in the admin with a Tiptap toolbar, and `renderRichText()` and `richTextToText()` in `brace-cms` to show it on a site.

## 0.2.5

### Patch Changes

- Resized images: `?w=`, `?h=`, `?fit=` and `?format=` on an uploaded image give a resized copy, cropped around the focal point, made by sharp when it is installed and cached on disk. Without sharp the original is sent. The admin's thumbnails ask for small copies.

## 0.2.4

### Patch Changes

- Media library: uploads stored next to the database with their type, image size, alt text and focal point; an `upload` field type; a Media page in the admin with drag-and-drop upload, and a file picker in the editor. Files are public, recognised by their content, and served so they can't run scripts. `media` and `uploads` are now reserved slugs.

## 0.2.3

### Patch Changes

- Singletons: `single: true` on a collection gives it exactly one entry, read and written at `/api/<slug>` without an id, with drafts and publishing as usual. The admin opens it straight in the editor.

## 0.2.2

### Patch Changes

- Group and array fields, at any depth, and `condition` to show a field only when another has a given value. Relations, `depth=1` and custom validators work inside groups and arrays, and errors name nested fields by path (`links.0.url`). An empty required field now says "Required", and conditional fields are checked in the same round as the rest.

## 0.2.1

### Patch Changes

- New field types `slug`, `email`, `url`, `json`, `color` and `datetime`; `unique: true` on fields, kept by SQLite; and `validate(value, doc)` for your own checks. A slug left empty is made from its source field. The admin edit form now sends the entry as JSON, and `publishedAt` is now a reserved field name.

## 0.2.0

### Minor Changes

- Backups: `brace-cms backup [file]`, and a Backups page in the admin to make and download them. This completes 0.2, "Safe to deploy": login, API keys, public collections, drafts and publishing, and backups.

## 0.1.3

### Patch Changes

- Drafts and publishing. Saving an entry changes its draft; the API returns the published version unless `?draft=1` is sent with a session or a read-write key. New endpoints `POST /api/:collection/:id/publish` and `/unpublish`, and `?publish=1` on create and update. The admin shows each entry's status and has Publish and Unpublish buttons. Entries in an existing database stay published.

## 0.1.2

### Patch Changes

- API keys, read-only or read-write and optionally limited to some collections, managed on a new API keys page in the admin. `access: { read: 'public' }` on a collection lets anyone read it without a key. The collection slugs `auth`, `keys`, `login`, `setup` and `backups` are now reserved.

## 0.1.1

### Patch Changes

- Admin users and login. The first visit to the admin creates the first admin account. Every API request except `/api/auth/*` now needs a session token (`Authorization: Bearer <token>`); after 5 failed logins an email is locked for 15 minutes.

## 0.1.0

The first version, published to npm.

- The `brace-cms` package and command: a Hono and SQLite content API for the collections in `cms.config.ts`, with paging, sorting, title search and relations, and a SvelteKit admin written in BraceML, served together on one port.
