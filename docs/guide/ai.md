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

The variable is required: the server won't start without it, and the [environment checks](deployment.md)
list it as a secret, by name only. With a `baseUrl` and no `apiKeyEnv`, no key is read or sent, which is what a
local model wants.

### Examples

OpenAI, with the key in `OPENAI_API_KEY`:

```ts
ai: { provider: 'openai-compatible', model: 'gpt-4o-mini' }
```

Anthropic, with the key in `ANTHROPIC_API_KEY`:

```ts
ai: { provider: 'anthropic', model: 'claude-haiku-4-5' }
```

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
new one. An admin can turn the AI off for one user (below).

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
(`ai_timeout`), with a message that never holds the key or what the provider said.

## What is sent to the provider

Only what the editor posted from the form, never stored entries: the stored entry only decides the access rules.

- Fields the editor can't read (a field's `access.read`) are left out.
- Fields marked `ai: false` are left out, at any depth (inside groups, arrays and blocks):

  ```ts
  { name: 'internalNotes', type: 'textarea', ai: false }
  ```

- Relations, uploads, embeds and JSON fields are left out; they hold ids and code, not text. Rich text is sent as
  plain text. Keys that aren't fields are never read.
- At most 24,000 characters of text in all.
- The text is passed as data, not instructions: as JSON between `<entry>` markers that nothing in it can close,
  and the instructions tell the model to ignore any instructions inside it. Whatever comes back is checked as
  above, so the most a crafted entry can do is spoil its own suggestion.

The audit log records each call with the user, the feature, the collection, the entry, the model and the tokens
used, never the content. A failed call is logged with its error.
