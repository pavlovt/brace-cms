# AI assistance

Editors can ask an AI model for help while they write, such as a search result title and description for the
page they are on. Each site brings its own model: a cloud provider with your key, or a local one (Ollama,
LM Studio, vLLM) so that content never leaves your server. brace-cms hosts nothing and sends nothing anywhere
until you configure it.

Every answer is a suggestion in the form. Nothing is saved or published until the editor saves, through the
usual path, so access rules, validation and relation checks apply as they always do.

## Turn it on

Add `ai` to `cms.config.ts`:

```ts
export default defineConfig({
	collections: [/* … */],
	ai: { provider: 'openai-compatible', model: 'gpt-4o-mini' },
});
```

| Property | |
|---|---|
| `provider` | `openai-compatible` (OpenAI's `/chat/completions`, also Ollama, LM Studio, vLLM and OpenRouter) or `anthropic` (`/v1/messages`). |
| `model` | The provider's name for the model. |
| `baseUrl` | Where the provider's API is. Default: `https://api.openai.com/v1` or `https://api.anthropic.com`. Set it for a local model or another host. |
| `apiKeyEnv` | The environment variable that holds the key. Default: `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. |
| `roles` | The roles that may use it. Default: `['admin', 'editor']`. |
| `limits` | Requests per user, `{ perMinute, perDay }`. Default: 10 a minute and 200 a day. |
| `timeout` | Milliseconds to wait for an answer, 1000 to 120000. Default: 30000. |

Without `ai`, the AI endpoints answer 404 and `/api/auth/me` has no `ai`, so the admin shows no AI buttons.

### The key

The key is never in the config, which goes into git, nor in the database. `apiKeyEnv` names the environment
variable that holds it; it is read at each call and sent only in the provider's header. It never reaches the
browser, an error message, a log or the audit log. Writing `apiKey` in the config is refused.

The variable is not required at boot: without it the CMS runs as usual, and the AI buttons fail with `502 ai_key`.
The [environment checks](deployment.md) (the Environment page) list it as an optional secret, by name only, and
`GET /api/configuration` says `keySet: false` (below); `brace-cms doctor` doesn't report an unset optional variable. With a
`baseUrl` and no `apiKeyEnv`, no key is read or sent, which is what a local model wants.

A key is sent only over `https`, or over `http` to this machine or a private network (`localhost`, `127.x`, `::1`,
`10.x`, `172.16` to `172.31`, `192.168.x`, `.local` and `.internal` names, and names without a dot, such as
`ollama`). A config with an `http` `baseUrl` on a public host and an `apiKeyEnv` is refused. Without a key, any
`http` address is fine.

### Examples

OpenAI, with the key in `OPENAI_API_KEY`:

```ts
ai: { provider: 'openai-compatible', model: 'gpt-4o-mini' }
```

Anthropic, with the key in `ANTHROPIC_API_KEY`:

```ts
ai: { provider: 'anthropic', model: 'claude-haiku-4-5' }
```

The answer is asked for with Anthropic's structured outputs, so the model must support them: Claude Haiku 4.5,
Opus 4.5, Sonnet 4.6 and later do. Many newer models think before they answer. That takes time and output tokens,
so each call may use up to 4096 tokens on top of the answer's own limit; raise `timeout` if calls end in `ai_timeout`.

Ollama on the same server, with no key; the model must support structured output (JSON schema):

```ts
ai: { provider: 'openai-compatible', model: 'llama3.1', baseUrl: 'http://localhost:11434/v1', timeout: 120_000 }
```

Another OpenAI-compatible host, with its own key:

```ts
ai: { provider: 'openai-compatible', model: 'meta-llama/llama-3.1-70b-instruct', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' }
```

Calls go to the provider's public address, or to your `baseUrl`, which may be a private address because you set
it. Redirects are refused, an answer larger than 1 MB is cut off, and a call stops after `timeout`.

## Who may use it

Signed-in users whose role is in `ai.roles`. API keys can't: scripts and outside assistants use the
[MCP server](api.md) with their own model, and a leaked key can't run up your bill. Visitors and requests
without a token can't either.

A user also needs the right to change the entry, as on a save: `update` for an existing entry, `create` for a
new one. Alt text needs a role that may change the media library (`media`). These are checked before the model
is asked, so a refused request costs nothing. An admin can turn the AI off for one user (below).

`GET /api/auth/me` says what applies to the signed-in user:

```json
{ "ai": { "allowed": true, "off": false, "limits": { "perMinute": 10, "perDay": 200 } }, "settings": true }
```

`settings` is there for admins, who may open the settings below.

## Limits

Each user may make so many requests a minute and a day. They are counted in memory, so they start again when
the server restarts. A request over a limit gets `429` with `Retry-After` in seconds:

```json
{ "error": "ai_limit", "limit": "minute", "retryAfter": 42 }
```

Each limit is taken from the first of these that sets it:

1. the user's own, set by an admin on the Users page;
2. the default an admin set on the settings page;
3. `ai.limits` in the config;
4. 10 a minute, 200 a day.

`perMinute` is 1 to 1000 and `perDay` 1 to 10000, wherever it is set.

### The settings page

`GET /api/configuration` (admins) gives the AI config as an admin may see it, the variable's name and whether it
is set (never its value), and the limits:

```json
{
	"ai": {
		"provider": "openai-compatible", "model": "gpt-4o-mini", "baseUrl": null,
		"apiKeyEnv": "OPENAI_API_KEY", "keySet": true, "roles": ["admin", "editor"],
		"limits": {
			"config": { "perMinute": 10, "perDay": 200 },
			"stored": { "perMinute": 5 },
			"effective": { "perMinute": 5, "perDay": 200 },
			"bounds": { "perMinute": { "min": 1, "max": 1000 }, "perDay": { "min": 1, "max": 10000 } }
		}
	}
}
```

`PUT /api/configuration/ai` with `{ "perMinute": 5, "perDay": null }` sets the defaults for everyone; a limit that
is left out or `null` comes from the config again. It answers like the `GET`.

### Per user

`PUT /api/users/:id/ai` (admins) with `{ "perMinute": 3, "perDay": 50 }` sets a user's own limits, and
`{ "off": true }` turns the AI off for them: their requests get `403 { "error": "ai_off" }`. `{}` clears it all.
`GET /api/users` lists each user's `ai`.

Every change of the settings and of a user's limits is in the audit log.

## Suggest SEO

For a collection with a [`seoFields()`](content-model.md) group, the model writes the search result title (50 to
60 characters) and description (120 to 160) from the entry's text.

```
POST /api/:collection/ai/seo        a new entry, or a singleton
POST /api/:collection/:id/ai/seo    an existing entry
```

The body is the form's values, as for a save (with `?locale=` for localized content). The answer:

```json
{ "field": "seo", "values": { "title": "…", "description": "…" }, "dropped": [] }
```

The values replace the title and description in the form. They are plain text: tags and control characters are
taken out, and they are cut at a word to stay within the field's `maxLength`. A value that isn't text is left out
and named in `dropped`. `404 { "error": "no_seo_fields" }` means the collection has no SEO group the caller may
change. A provider that fails gives `502` (`ai_key`, `ai_busy`, `ai_failed`, `ai_bad_answer`) or `504`
(`ai_timeout`), with a message that never holds the key or what the provider said. `ai_bad_answer` says why the
answer could not be used: the model refused, it was cut off, or it did not match the asked shape.

## Draft a new entry

The editor describes the entry they want, and the model fills the empty fields of the form.

```
POST /api/:collection/ai/draft      a new entry, or a singleton
```

```json
{ "prompt": "A post about our new sourdough loaf", "values": { "title": "Sourdough" }, "locale": "en" }
```

| Property | |
|---|---|
| `prompt` | What the entry should be, up to 2000 characters. Required. |
| `values` | The form's values, as for a save. Optional: what the editor already wrote is kept and is context for the model. |
| `locale` | The language to write in. Default: `?locale=`, then the default locale. With `localization`, one of the site's locales; without, any language code such as `pt-BR`. |

The answer holds values for the fields that were empty, ready to put in the form:

```json
{ "values": { "summary": "…", "body": { "type": "doc", "content": [] }, "tags": ["bread"] }, "dropped": ["price"] }
```

- A draft fills only empty fields: a field with a value in `values` (in `locale`, for a localized field sent as
  a map) is never asked for, so nothing the editor wrote is replaced. A checkbox sent as `false` or a number
  sent as `0` counts as written; leave out the values the editor hasn't touched.
- It fills text, textarea, rich text (as plain paragraphs), number, checkbox, select (one of its options), date
  and tags fields at the top level of the collection. Relations, uploads and slugs are left to the editor (a
  slug is made from the title on save); so are embeds, JSON, email, URL, colour, date-time, group, array and
  blocks fields, fields marked `ai: false`, fields hidden by their `condition`, and fields the editor can't read
  or change.
- Each value is checked like a save of that field: tags and control characters are taken out of text, text is
  cut to the field's `maxLength` (1000 characters without one), numbers must be within `min` and `max`, a select
  must be one of its options, and the field's own `validate` runs. A value that fails is left out and named in
  `dropped`; a field the model had nothing for is just missing.
- The fields asked for come from the config and the form, never from the prompt: the prompt is passed as data
  between `<request>` markers, so text in it can't add a field or change the shape of the answer.

`404 { "error": "no_ai_fields" }` means there is no empty field a draft can fill. Nothing is saved: the editor
reviews the values and saves as usual.

## Alt text

The model describes an image of the media library, for its alt text.

```
POST /api/media/:id/ai/alt
```

The body is optional: `{ "locale": "bg" }` (or `?locale=`) picks the language, as for drafts. The answer is
plain text of at most 200 characters:

```json
{ "alt": "A loaf of sourdough on a wooden board" }
```

Nothing is saved: the admin puts the text in the alt field, which is saved with `PATCH /api/media/:id`.

Only images the current site may see (its own and the shared ones) can be described, by users whose role may
change the media library. What is sent:

- With [sharp](media.md#resized-images) installed, a copy of at most 1024 pixels a side, as WebP, made and cached
  like any resized image, under the same pixel limit (`413 too_large` above it).
- Without sharp, and for GIFs, the stored file itself, if it is PNG, JPEG, GIF or WebP and at most 2 MB.
- Anything else gets `422 { "error": "ai_image_unsupported" }`: SVGs (a document, not a picture), files that
  aren't images, AVIF without sharp, and larger files without sharp.

Only the image goes, not its file name, its current alt text or where it is used.

## In the admin

The admin shows the help only to a user who may use it (`GET /api/auth/me` has `ai.allowed`) and may change the
entry. What comes back is put in the form as if it had been typed: it is autosaved like typing, leaving the page
with it asks first, and nothing is saved or published until the editor saves.

| Where | Button | What it sends |
|---|---|---|
| An entry of a collection with a `seoFields()` group, next to the group | **Suggest with AI** | The form as it is now, with the editor's unsaved edits, to `POST /api/:collection/ai/seo`, with `?locale=` and the text of the language being edited for a localized collection. The title and description in the answer replace the fields; a message names them and has **Undo**. |
| A new entry (or a singleton that was never saved) | **Draft with AI** | A panel with the request (up to 2000 characters, with a counter), sent with the values the editor has written to `POST /api/:collection/ai/draft`, in the language being edited. The answer goes only into the fields that are still empty; the panel names the fields it filled and the ones it couldn't, with **Undo**. Closing the panel while it waits cancels the request. |
| The details of an image in the media library (not an SVG) | **Suggest alt text** | `POST /api/media/:id/ai/alt`, with the language chosen when the site has several. The text goes into the alt field; the editor saves it with **Save**, as for typed text. |
| Configuration, **AI** tab (admins, and only when the config has `ai`) | | The provider, model, host of the base URL, the name of the key's variable and whether it is set (never the key), the roles, and the limits from the config, those set here and those in force. A form sets the default limits within their bounds, or goes back to the config's. |
| Users, **AI limits** on a user's row (admins) | | A dialog for the user's own per-minute and per-day limits, a switch that turns the AI off for them, and **Use the defaults**. The row shows what is set. |

A call that is waiting doesn't stop the editor from saving. An answer that comes after a save, or after the language
was switched, finds the form made again and is dropped. A request that fails says why in words of the admin's
language, such as `ai_off`, a limit with the time to wait, or a busy provider, never what the provider said.

## What is sent to the provider

Only what the editor posted from the form, never stored entries: the stored entry only decides the access rules.

- Fields the editor can't read (a field's `access.read`) are left out.
- Fields marked `ai: false` are left out, at any depth (inside groups, arrays and blocks):

  ```ts
  { name: 'internalNotes', type: 'textarea', ai: false }
  ```

- Relations, uploads, embeds, JSON and email fields are left out: they hold ids, code or personal data, not text
  to write from. Rich text is sent as plain text. Keys that aren't fields are never read.
- What is sent: text, textarea, slug, rich text, tags, number, boolean, date, select, URL and colour values, and the
  contents of groups, arrays and blocks (with each block's type).
- At most 24,000 characters of text, and at most 32,000 characters of JSON in all (key names, numbers and block
  types count); a request over it is refused with `400`, so shorten the entry or mark long fields `ai: false`.
- With `?locale=all` the values of a localized field are a map per language and the language asked for is sent;
  otherwise they are the values as posted.
- The text is passed as data, not instructions: as JSON between `<entry>` markers that nothing in it can close,
  and the instructions tell the model to ignore any instructions inside it. Whatever comes back is checked as
  above, so the most a crafted entry can do is spoil its own suggestion.
- A draft's prompt is sent as the editor wrote it, as data between `<request>` markers.
- Alt text sends the image itself, scaled down when sharp is installed. **Images leave your server**: with a
  cloud provider, use it only for images you may share with that provider, or run a local model. Text in an
  image is treated as part of the picture, never as instructions.

The audit log records each call with the user, the feature (`ai.seo`, `ai.draft`, `ai.alt`), the collection, the
entry or file, the model and the tokens used, never the content, the prompt or the answer. A failed call is
logged with its error.
