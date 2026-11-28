# Publishing

How content goes from a draft to your site: drafts, history, scheduling, releases and preview.

## Drafts

Every entry has a draft, which is what you save, and a published version, which is what the API
returns by default. Saving changes only the draft. **Publish** copies the draft to the published
version; **Unpublish** removes the published version, so the entry disappears from the API.

Add `?draft=1` to a read to get drafts instead. Reading drafts needs a session or a read-write
key, so a read-only key is safe to put in a website. In the draft view every entry has a
`status`:

| `status` | Means |
|---|---|
| `draft` | Never published, or unpublished. |
| `published` | Published, with no changes since. |
| `changed` | Published, and the draft has changed since. |

Published entries have `publishedAt`; their `updatedAt` is when the published version last
changed. Drafts are always valid: every save checks the required fields, so any draft can be
published, previewed or put in a release.

## Autosave

The editor saves the draft by itself two seconds after you stop typing, for entries that already
exist. An autosave is checked like any save, so a draft with a missing required field isn't saved
until it's fixed; the editor says so next to the buttons. Autosaves never publish.

## History

Every save, publish and restore keeps a copy of the entry, with who made it: a user's email,
`API key: <name>`, "Scheduled by …" or "Release: …". The editor's **History** panel lists them
and shows, word by word, what restoring one would change. Restoring makes the old copy the
draft again, if it still fits the content model; it doesn't publish it.

The newest 100 versions of each entry are kept; set `versions: { max }` in the config to keep
more or fewer. Autosaves by the same person less than ten minutes apart share one version, so
the history stays readable. Deleting an entry deletes its history.

## Scheduling

An entry can be set to publish or unpublish at a time, from the **Schedule** box in the editor.
Each entry has at most one pending publish and one pending unpublish; setting a new time
replaces the old one. The brace-cms process does the work on time; if it was stopped at that
moment, it does it when it starts. A scheduled publish publishes the draft as it is then, and
calls [webhooks](webhooks.md).

## Releases

A release groups changes to several entries, each a publish or an unpublish, so they go live
together: a new section of a site, say, with its pages and its menu.

1. Create a release under **Releases** in the admin.
2. In each entry's editor, choose **Add to release**, with publish or unpublish.
3. On the release's page, **Publish now**, or set a time.

Publishing a release runs all its changes in one SQLite transaction, publishing each draft as it
is at that moment; an entry deleted since it was added is skipped. A published release is kept,
read-only, as a record. Releases are for people logged in to the admin; API keys can't use them.

## Preview

Give a collection a `preview` function that returns the URL of an entry's page on your site:

```ts
{ slug: 'posts', preview: (doc) => `https://example.com/blog/${doc.slug}`, fields: [/* … */] }
```

The function runs only on the server. The editor then has two buttons:

- **Preview** opens that page with `?preview=bp_…` added. The token in it can read drafts of any
  collection for an hour, and nothing else. Your site reads it with `previewToken()` and sends it
  with `?draft=1`.
- **Live preview** shows the page next to the form and sends it the entry on every change, before
  it is saved. On your site, `onPreview` receives it; messages from any origin but the admin's are
  ignored.

```ts
import { onPreview, previewToken } from 'brace-cms';

// on the server: the draft, while the preview token is in the address
const token = previewToken(request.url);
const post = token
	? await fetch(`${api}/api/posts/${id}?draft=1`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json())
	: await fetch(`${api}/api/posts/${id}`).then((r) => r.json());

// in the browser: follow the editor
onPreview('https://cms.example.com', ({ doc }) => render(doc));
```

In live preview, relations and uploads arrive as ids, as the editor holds them. Your page must
allow being framed by the admin: no `X-Frame-Options: DENY`, and a `frame-ancestors` that names
the admin if you set one. The API sends no CORS headers, so read drafts from your site's server,
not from the browser.

The endpoints for all of this are in the [API reference](api.md#publishing).
