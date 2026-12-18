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

### Caching

Without a token, the answer is `Cache-Control: public, max-age=10`, tagged `flags` and `brace` (see
[caching](api.md#caching)). With `cache.purge` in the config, publishing, unpublishing or deleting a published
flag entry purges `flags`, so a flag flipped during an incident takes effect in seconds, and in ten seconds at
most without a purge. With a token the answer is `private, no-cache`.

### Restoring a database

The flags' values are in the database. A backup restored into another environment, such as production into
staging, brings production's values along: review the flags after a restore.
