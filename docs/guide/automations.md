# Automations

Make brace-cms react when something happens, without writing code: email the reviewers when an
entry goes into review, or tell another service when a post is published. An automation is one
trigger, conditions, and a list of actions. There are no loops, variables or branches; for those,
write a [hook](hooks.md).

## Write one

In `cms.config.ts`, or in the admin under **Automations** (admins only), where you write the same
JSON. Those from the config can't be changed in the admin.

```ts
export default defineConfig({
	collections: [/* … */],
	email: { from: 'website@example.com', smtp: { host: 'smtp.example.com' } },
	automationTargets: { hosts: ['hooks.slack.com'], emails: ['*@example.com'] },
	automations: [
		{
			name: 'Notify reviewers',
			as: 'editor',
			on: { event: 'stage.changed', collection: 'posts' },
			if: { stage: { eq: 'in_review' } },
			do: [
				{ email: { to: 'role:reviewer', subject: 'Review: {{entry.title}}', text: 'From {{user.email}}' } },
				{ webhook: { url: 'https://hooks.slack.com/services/…', body: { text: '{{entry.title}} needs review' } } },
			],
		},
	],
});
```

| Key | Means |
|---|---|
| `name` | Its name; each has its own. |
| `as` | The role the actions run as. |
| `on` | The trigger: `event`, and what it is about. |
| `do` | The actions, in order. |
| `if` | Conditions on fields, with the [`where` operators](api.md#filtering); also `id`, `status` and `stage`. |
| `changed` | Only when one of these fields changed. |
| `roles` | Only when someone with one of these roles made the change. |
| `sites` | Only in these [sites](content-model.md). |
| `chain` | `true` lets its changes start other automations. |
| `enabled` | `false` turns it off. |

## Triggers

| `on.event` | Also needs | Starts when |
|---|---|---|
| `entry.created` | `collection` | An entry is made. |
| `entry.updated` | `collection` | A draft is saved or an old version restored. Autosaves don't count. |
| `entry.published`, `entry.unpublished` | `collection` | An entry goes live, or is taken down. |
| `entry.deleted` | `collection` | An entry is deleted or moved to the trash. |
| `stage.changed` | `collection` | An entry moves to another [workflow stage](publishing.md). |
| `release.published` | | A release is published. Its entries also start the entry triggers. |
| `form.submitted` | `form` | A [form](forms.md) is sent. |
| `schedule` | `every`: `hour`, `day` or `week`; `at`: `HH:MM` | Times are UTC and weeks start on Monday. Runs missed while the server was off happen once. |
| `manual` | `collection` | Someone who may change the entry presses its button on the entry's page. |

`changed` compares with what was stored just before: for `entry.updated`, changes autosaved
earlier don't count, so use `entry.published` to compare with what was live.

## Actions

| Action | Does |
|---|---|
| `{ "email": { "to", "subject", "text" } }` | Sends [email](forms.md#email). `to` takes addresses and `role:<name>`. As in a webhook, `{{entry.…}}` can't name a field with an `access.read` rule, and is empty for a collection with one and for the shop's orders: a mail has no reader whose rights could be checked. |
| `{ "webhook": { "url", "body" } }` | Posts `body` as JSON, by default what happened; fields with an `access.read` rule are left out of the entry, and `{{entry.…}}` can't name them; the entry of a collection with an `access.read` rule, or of the shop's orders, is `null` and `{{entry.…}}` is empty (see [webhooks](webhooks.md)). [Retried and logged](webhooks.md) like a webhook, without a signature. |
| `{ "set": { "field": value } }` | Changes fields of the draft. |
| `{ "publish": true }`, `{ "unpublish": true }` | Publishes the entry or takes it down. |
| `{ "stage": "name" }` | Moves it to a workflow stage. |
| `{ "create": { "collection", "data" } }` | Creates an entry. |
| `{ "purge": { "tags", "collections" } }` | Purges the CDN's [cached reads](api.md#cache-tags) by tag. See below. |

`set`, `publish`, `unpublish` and `stage` need an entry, so they don't work after a deletion, a
form, a release or a schedule.

### Purging the CDN

`purge` asks the CDN to drop cached reads, the same way [`cache.purge`](api.md#caching) does on its own
when an entry changes. Use it for what brace-cms can't know about, such as a scheduled purge of a
whole collection, or of the page that a form submission changes. It takes `tags`, `collections` or both:

```ts
{ purge: { tags: ['entry:pages:{{entry.id}}', 'footer'], collections: ['news'] } }
```

- `collections` stands for the tags `collection:<slug>` and `list:<slug>` of each one, which cover every
  read of it.
- `tags` are cache tags: 1 to 200 letters, digits and `: _ . -`, at most 100. They can hold
  placeholders, and are checked again once these are filled in: a tag that isn't valid after that (a
  title with a space in it, say) fails the run, and the actions after it don't run.
- The config needs `cache.purge`, or the automation is refused when it is saved, and a stored one
  that finds it gone fails its run. A purge is queued like any other, so it is retried and appears in
  **Configuration > Cache** and in the [webhooks' log](webhooks.md#cache-purges); the run's log names its
  delivery. A purge that can't be queued fails that run only.
- Purging needs the `cache` permission: the role in `as` must have it (`admin`, or a [custom
  role](access.md) with `cache: true`), and so must whoever saves an automation that purges. An
  automation of the `editor` role can't purge.

Text values can hold placeholders: `{{entry.title}}`, `{{entry.id}}`, `{{collection}}`,
`{{user.email}}`, `{{site}}`, `{{stage}}`, `{{from}}`, `{{form.email}}`, `{{release.name}}` and
`{{now}}`. In `purge`, only `tags` take them. A localized field gives its default locale, and a missing value gives nothing. A value
that is only a placeholder keeps its type, so a number stays a number. Recipients and webhook
addresses can't hold placeholders.

## What keeps them in bounds

- **A role.** Changes are requests to the API made as the role in `as`, so its permissions, the
  collection's access rules and your hooks apply. History and the audit log name the automation.
- **Allow-lists.** Webhooks go only to `automationTargets.hosts` (`*.example.com` works) and email
  only to `automationTargets.emails` (`*@example.com` works) or to the users of a role. Both are
  set in the config file, and checked when an automation is saved and again when it runs.
- **No loops.** Changes an automation makes start no automation unless it has `chain: true`, and
  never more than three in a row.

## Running

Conditions are checked as the change happens. The actions run after it is saved, one run at a
time; an automation can't stop or alter a save. A run stops at the first action that fails, and
what was done before stays. Only webhooks are retried. A run still waiting when the server stops
continues when it starts again.

Each automation's page in the admin shows its last 50 runs; the newest 1000 are kept, for as long
as the audit log. A finished run doesn't keep the entry's or the form's values, but the delivery
log of a webhook action does, and so does the audit log of what was changed.

**Test** on the same page tries an automation against an entry, or form data, and shows which
conditions hold and what each action would send or change. Nothing is done. It checks the role's
permissions, not the validation or access rules a change would meet.

## API

For admins, except the last two.

| Request | Does |
|---|---|
| `GET` or `POST /api/automations` | Lists them, or creates one. |
| `PATCH` or `DELETE /api/automations/:id` | Changes or deletes one made in the admin. |
| `GET /api/automations/:id/export` | The definition as JSON. |
| `GET /api/automations/:id/runs` | The newest 50 runs. |
| `POST /api/automations/test` | `{ automation, id?, form? }`: the test described above. |
| `GET /api/automations/manual?collection=` | The manual ones, for users who may change entries there. |
| `POST /api/automations/:id/run` | `{ id }`: runs a manual one on an entry. |
