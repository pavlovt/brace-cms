# Working with AI assistants

brace-cms is built so that an assistant can read your content model, query content and write drafts without guessing.
Three things help it: an MCP server, a short reference file, and a command that validates the config.

## The MCP server

AI assistants that speak the [Model Context Protocol](https://modelcontextprotocol.io) can read and edit content at
`/api/mcp` (Streamable HTTP). Create an API key for the assistant in the admin, under **API keys**, and send it as
`Authorization: Bearer <key>`; there is no other way in. Most clients take a configuration like this:

```json
{
  "mcpServers": {
    "my-site": {
      "type": "http",
      "url": "https://cms.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${BRACE_CMS_KEY}" }
    }
  }
}
```

Keep the key in an environment variable, not in a file that goes into git. Give a read-only key to an assistant that
only needs to read, and limit it to the collections it needs. What an assistant reads is sent to whoever runs the model.

### The tools

A key gets only the tools it can use, and only the collections it was made for.

| Tool | |
|---|---|
| `describe_collection` | The fields of a collection (or of all of them): name, type, `required`, select options, the collection a relation points to. Fields with an `access.read` rule are left out. An assistant should call it first. |
| `get_entry` | One entry; no `id` for a collection with a single entry. `select` names the fields to return, `depth` (1 to 3) fills in relations and uploads. |
| `list_entries` | A page of entries: `limit`, `page`, `sort` (`-` before it for descending), `where`, `select`, `depth`. |
| `search_entries` | Full-text search, best matches first: `query`, `limit`, `page`, `select`, `depth`. |
| `create_draft` | Make an entry as a draft. Needs a read-write key. |
| `update_draft` | Change the draft of an entry. What is published stays as it is. |
| `publish_entry` | Publish the draft, so it goes live. |

`get_entry`, `list_entries` and `search_entries` take `draft: true` (for a key that can write) to read drafts, and
`locale` when the site is localized.

`where` is `{ field: { operator: value } }`, and a bare value means `eq`:

```json
{ "collection": "posts", "where": { "status": "published", "views": { "gte": 100 }, "tags": { "contains": "news" } }, "sort": "-publishedAt", "select": ["title", "slug"], "limit": 10 }
```

The operators are those of [`where[field][op]`](api.md#entries): `eq`, `ne`, `in` and `nin` (a list), `lt`, `lte`,
`gt`, `gte`, `contains` and `exists` (`true` or `false`); which of them apply depends on the field's type.

Each call is an API request with the key, so its collections, the access rules, hooks and the audit log all apply.
`create_draft` and `update_draft` never publish. A mistake comes back as an error the assistant can read, such as
`Unknown operator "x"; use eq, ne, in, nin`. There is no rate limit of its own; put one in front if the endpoint is
public.

## A reference for assistants

[`llms.txt`](https://pavlovt.github.io/brace-cms/llms.txt) is a dense reference for assistants: the config, the
field types, queries, hooks, webhooks and the typed client. It is also in the package, at
`node_modules/@brace-cms/cms/dist/llms.txt` (or `@brace-cms/cms/llms.txt` for `require.resolve`), so an assistant
working in your project can read the version that matches what is installed.

A project made with `npm create @brace-cms@latest` has an `AGENTS.md` that points to it and lists the commands.
Assistants such as Claude Code, Codex and Cursor read that file at the start.

## Checking the config

`brace-cms check` loads `cms.config.ts` alone, with no database and no environment, and says whether the content
model is valid:

```sh
npx brace-cms check          # prints the collections and their fields
npx brace-cms check --json   # { "ok": true, "config": "…", "collections": [{ "slug", "single", "fields" }] }
```

An invalid model gives `{ "ok": false, "error": "…" }` and exit code 1; exit code 2 means it could not run (no config
file, a wrong argument). An assistant should run it after every change to the config, then
[`brace-cms types`](types.md) to update the types. [`brace-cms doctor`](deployment.md#checking-a-deploy-with-brace-cms-doctor)
checks the environment, database, storage and mail before a deploy.

The [OpenAPI document](api.md#openapi) at `/api/openapi.json` describes every endpoint and the schema of each
collection, for tools that read it.
