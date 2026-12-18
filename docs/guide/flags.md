# Feature flags

Switch a banner, a new checkout or a beta section on and off, and change small per-environment values such as
a "from" address or a page size, without a deploy. A flag is a boolean; a setting is a string, a number or JSON.
Your site reads them all at once from `GET /api/flags`. It is deliberately small: targeting by user, role or
country, percentage rollouts and scheduled flips are what Unleash, GrowthBook, Flagsmith and OpenFeature are for.

Flags never hold secrets. Passwords, API keys and tokens go in your host's secret store, as environment
variables; a flag can be read by anyone who may read the flags, and by everyone when it is `public`.

## Turn them on

List the flags and their defaults in `cms.config.ts`. Listing them, even as `flags: []`, turns the feature on:

```ts
export default defineConfig({
	collections: [/* … */],
	flags: [
		{ key: 'newCheckout', type: 'boolean', value: false, description: 'The new checkout', production: true },
		{ key: 'banner', type: 'string', value: '', public: true },
		{ key: 'perPage', type: 'number', value: 12, public: true },
		{ key: 'homepage', type: 'json', value: { sections: ['news', 'events'] } },
	],
});
```

| Property | |
|---|---|
| `key` | What the code asks for: letters, digits and `_`, starting with a letter, at most 100. Not a name objects already have, such as `constructor`. |
| `type` | `boolean`, `string`, `number` or `json`. |
| `value` | The default, used until the flag is set in the admin. It must fit the type. |
| `description` | What it is for, shown in the admin. |
| `public` | Anyone may read it from `GET /api/flags`, without a token. Default: only users and API keys that may read the flags. |
| `production` | The admin asks to confirm before it is changed. |

At most 500 flags. With `flags` in the config, no collection of yours may be called `feature-flags` or `flags`.

## The collection

The values set in the admin live in a collection that brace-cms adds itself, `feature-flags`, with one entry
per flag. It is a collection like any other, so it has versions, the audit log, webhooks, automations, the MCP
server and `/api/feature-flags`. It is never written to `cms.schema.json`, and the content-type builder doesn't
offer it.

| Field | |
|---|---|
| `key` | The flag's key, unique. An entry with a key from the config sets that flag; one with another key adds a flag. |
| `type` | As in the config. For a key in the config, the config's type counts. |
| `value` | The value of a string, number or JSON flag. A boolean flag has none: `enabled` is its value. |
| `enabled` | A boolean flag's value. For the other types, whether `value` is in force. |
| `public` | Whether anyone may read it. When set, it decides over the config's `public`. |
| `production` | The admin asks to confirm before it is changed. |
| `overrides` | Rows of `{ site, locale, enabled, value }`, which set the flag for a site, a locale or both. |

Only the published copy of an entry counts. A draft never changes how the site behaves, so save a change and
publish it when it should take effect. With `sites` the collection is shared: there is one set of flags, and an
override names the site.

### Who may change them

Flags change how the whole site behaves, so editors and authors only read them. An admin may change them, as
may a role of your own that lists the collection, and an API key whose collections name it:

```ts
roles: {
	operator: { label: 'Operator', collections: { 'feature-flags': ['create', 'update', 'publish'] } },
},
```

A read-write API key for every collection reads the flags but doesn't change them. Releases never hold flag
entries, and a role needs no `publish` on `feature-flags` to use releases.

With `sites`, the `feature-flags` collection is shared by all sites. A custom role limited to some `sites` that
is granted `feature-flags` can therefore change the flags and the overrides of every site, not only its own.
Grant the collection only to roles that may do that.

## The Flags tab

The admin lists the flags under Configuration, Flags, for everyone who may read the collection (admins, editors and
authors by default). Each row shows the key, the type, the value, badges (`production`, `public`, `stale`, and
`draft pending` for an entry that is not published or has unpublished changes), who changed it last and when, and
when it was last read.

- A switch turns a boolean flag on or off and publishes the change in one step. A flag that only the config lists
  gets its entry the first time it is switched. A `production` flag asks to confirm first.
- A string, number or JSON flag is edited in a sheet: the value, checked against the type, and whether it is in
  force. When it is off, the flag falls back to the config's default.
- A row that is `draft pending` can't be switched here, as that would publish the rest of the draft too. Open
  its entry from the row, review it and publish it there.
- **New flag** creates and publishes a flag that is not in the config. **Export** downloads `flags.json` (see
  [the admin's view](#the-admins-view-the-export-and-stale-flags)).
- A key or value that [looks like a secret](#the-admins-view-the-export-and-stale-flags) is marked in the list and
  while it is typed, as flags can be public.
- Users who may read the flags but not change them (editors and authors) see the list with the controls turned
  off. Changing a flag needs `update` and `publish` on `feature-flags`, and creating one `create` and `publish`.

The `feature-flags` collection is not among the content in the sidebar or on the dashboard, as the tab is where it
is used. Its entries still open at `/feature-flags/<id>`, which the row links to, for the overrides and the history.

## Reading them

`GET /api/flags` returns one small document:

```json
{ "flags": { "banner": "Spring sale", "perPage": 12, "newCheckout": true } }
```

| Query | |
|---|---|
| `site` | With `sites`: the site the values are for. Default: the site of the request's host, or the first. |
| `locale` | With `localization`: one of the site's locales. Default: the default locale. |

Without a token, it holds only the `public` flags. With a user's token, or an API key, that may read the
`feature-flags` collection it holds them all; a key limited to other collections, or a role that doesn't list
the collection, gets the public ones. A flag that is not public is never named to someone who may not read it,
so an unreleased feature's name isn't published by accident.

Each flag's value is the first of these that sets one:

1. an override for the site and the locale,
2. an override for the site,
3. an override for the locale,
4. the published entry,
5. the config's default.

A boolean flag takes the first `enabled` that is `true` or `false`, so an entry can switch off a flag whose
default is on. A string, number or JSON flag takes the first `value` whose `enabled` is on; a layer that is
off, or whose value doesn't fit the type, leaves the decision to the next one. A flag only in the collection
with no value anywhere is left out. A stored value never changes a flag's type.

### Reading flags in your front end

The [typed client](types.md#the-client) reads them with `readFlags`. `brace-cms types` writes each flag of the
config into `Schema`, with the type of its value (`json` flags are `unknown`):

```ts
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from './cms-types';

const cms = createClient<Schema>({ url: 'https://cms.example.com' });
const flags = await cms.readFlags({ locale: 'en' });
if (flags.newCheckout) showNewCheckout(); // boolean | undefined
const perPage = flags.perPage ?? 12; // number | undefined
```

`readFlags` takes `site`, `locale` (the client's own are the default), `signal` and `headers`, and throws a
`CmsError` like the other calls. Each flag is optional in the result: one the caller may not read, or that has no
value, is missing, so give it a fallback. A key the types don't know, such as one added to the config since the
types were written, is `unknown`. The `feature-flags` collection itself is not in the generated types.

### Caching

Without a token, the answer is `Cache-Control: public, max-age=10`, tagged `flags` and `brace` (see
[caching](api.md#caching)). With `cache.purge` in the config, publishing, unpublishing or deleting a published
flag entry purges `flags`, so a flag flipped during an incident takes effect in seconds, and in ten seconds at
most without a purge. With a token the answer is `private, no-cache`.

### The admin's view, the export and stale flags

Users who may read the `feature-flags` collection (admins, editors and authors by default; never API keys or
callers without a token) have two more calls under `/api/configuration/flags`. Neither is cached.

`GET /api/configuration/flags` lists every flag, the config's and the entries', sorted by key:

```json
{
  "truncated": false,
  "flags": [
    {
      "key": "newCheckout",
      "type": "boolean",
      "description": "The new checkout",
      "public": true,
      "production": true,
      "source": "both",
      "default": false,
      "entry": {
        "id": "…",
        "enabled": true,
        "value": null,
        "published": true,
        "hasDraftChanges": false,
        "overrides": [{ "site": "shop", "locale": null, "enabled": false, "value": null }]
      },
      "effective": true,
      "lastChange": { "at": "2026-12-18T10:00:00.000Z", "by": "ana@example.com", "action": "entry.publish" },
      "lastReadAt": "2026-12-18T11:59:30.000Z",
      "stale": false,
      "looksSecret": false
    }
  ]
}
```

- `source` is `config` (a default and no entry yet, with `entry: null`), `entry` (an entry for a key the config
  doesn't list, with `default: null`) or `both`.
- `entry.enabled`, `value` and `overrides` are those of the published copy, which is what is live, or of the draft
  when nothing is published. `hasDraftChanges` is true when the draft differs from the published copy.
- `effective` is what `GET /api/flags` gives this caller: for the caller's `site` (`?site=`) and the default
  locale, from the published entry over the default. `null` means the flag has no value.
- `lastChange` is the newest audit-log row for the entry (create, update, autosave, publish, unpublish, stage,
  restore): when, by whom (the user's email or the key's name), and which action. It is `null` for a flag with no
  entry, and for an entry that was written without the API. Audit rows are kept for `audit.days` (365 by
  default), after which it is `null`.
- `looksSecret` is `looksSecret(key, effective)` of `@brace-cms/schema`: a key such as `apiToken`, or a value
  shaped like a provider's key, a JWT or a long random string. A guess, to warn before a secret is saved in a flag
  that anyone with the right may read.
- At most 500 flags are listed; `truncated` is true when there were more.

`GET /api/configuration/flags/export` downloads the published state as `flags.json`
(`Content-Disposition: attachment`), and writes `flags.export` with the number of flags to the audit log:

```json
{
  "exportedAt": "2026-12-18T12:00:00.000Z",
  "flags": [
    { "key": "newCheckout", "type": "boolean", "value": true, "enabled": true, "public": true,
      "production": true, "description": "The new checkout", "overrides": [{ "site": "shop", "locale": null, "enabled": false, "value": null }] }
  ]
}
```

`value` is the effective value for the caller's site and the default locale (`null` for none). `enabled` is the
published entry's switch, or for a flag only in the config, a boolean flag's default and `true` for the others.
An entry that is only a draft is left out, as it is not in force. Keep it as a record before a risky change; the
file is not an import format.

#### Stale flags

Every successful `GET /api/flags` notes which flags it returned: a flag the caller may not read is not noted for
that call. The time of the last read of each flag is kept in memory, saved to the `flag_reads` setting at most
once a minute and when the server stops, and loaded again at the next start. A failure to save never fails the
read. At most 1000 keys are kept; past that, the one read longest ago is forgotten.

A flag is **stale** when it hasn't been read for 30 days, so the code that reads it may be gone, and the flag can
be removed. Until reads have been recorded for 30 days, which starts the first time the server starts with
`flags` in the config, nothing is stale; a flag with no entry yet is counted from then, and one with an entry from
when the entry was made, if that is later. A flag that returns no value (a string, number or JSON flag that is
off, with no default) is never returned, so it goes stale like one nobody reads.

### Settings brace-cms applies itself

Two string flags are read by brace-cms itself, so a value that differs per environment can be changed in the admin
without a deploy. Make the flag (in the Flags tab, or listed in `flags`), set the type to string, publish it and switch it on:

| Key | Replaces | Value |
|---|---|---|
| `emailFrom` | `email.from`, the sender of every mail brace-cms sends | a bare address, `cms@example.com` |
| `siteUrl` | `url`, in the links of the password-reset and magic-link mails | `https://cms.example.com`, no user name, query or fragment |

The value is checked when it is saved, and again when it is used: an entry that was written around the API with a
bad value is ignored and the config's value stays. An empty value means "not set". These flags are never returned to
the public (`public` has no effect on them), only to those who may read the flags. They have no overrides per site or
locale, and are refused if given any. `url` itself is not replaced where it has to match what a sign-in provider has
registered (the OAuth callback addresses). Mail is still sent only when `email` is configured, and the links in it
only when `url` is too: `siteUrl` replaces the address, it doesn't switch the links on.

Where a mail comes from and where its links lead are what a phishing mail needs, so **only an admin user may create,
change, publish, unpublish or delete these two flags**. A custom role or an API key that may change flags (such as the
`operator` role above) can change all the others, and is refused these with `403`.

### Restoring a database

The flags' values are in the database. A backup restored into another environment, such as production into
staging, brings production's values along: review the flags after a restore.
