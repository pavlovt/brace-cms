# Webhooks

Tell another service when content changes, for example to rebuild a static site. To run code of
your own inside the CMS instead, or to stop a change, use [hooks](hooks.md).

Add webhooks in the admin under **Webhooks**: a name, a URL and the events to send. **Send a
test** sends a `ping`, and each webhook shows its deliveries with every try.

## Events

| Event | When |
|---|---|
| `entry.publish` | An entry is published: by a click, with `?publish=1`, on schedule, or in a release. |
| `entry.unpublish` | An entry is unpublished. |
| `entry.delete` | An entry is deleted. |
| `entry.stage` | An entry moves to another [workflow](publishing.md#review-workflow) stage. The body has `stage` and `from` instead of `entry`. |
| `release.publish` | A release is published. Each entry in it also sends its own `entry.publish` or `entry.unpublish`. |
| `form.submit` | A [form](forms.md) is sent. The body has `form` and `submission: { id, data, createdAt }`, and is kept in the delivery log. |
| `ping` | **Send a test** in the admin. |

Saving a draft isn't an event: nothing a site shows has changed.

## The call

Each call is a `POST` with a JSON body:

```json
{ "event": "entry.publish", "collection": "posts", "id": "…", "entry": { "title": "…" }, "occurredAt": "2026-11-28T18:22:24.000Z" }
```

With `sites` in the config, entry events also have `site`.

`entry` is the published entry for `entry.publish`, and `null` otherwise. With localisation, a localized
field holds every locale, `{ "en": "…", "bg": "…" }`. For `release.publish`
the body has `release` and its `items` instead.

A webhook has no reader whose rights could be checked, so a field with an `access.read` rule is left out of
`entry`, whatever the rule says. For the same reason a collection whose `access.read` is a rule (a function) sends
`entry: null`: the webhook hears that an entry changed, with its `collection` and `id`, and fetches it with an API key
the rule lets in if it needs more. So do the [shop's](shop.md) orders, whatever rules their collection has, as they
hold customers' details. A collection with `access.read: 'public'`, or with no `access.read` (staff and API keys read
it), sends the whole entry. The same goes for the `entry` of an [automation's](automations.md) webhook.

| Header | Is |
|---|---|
| `X-Brace-Event` | The event. |
| `X-Brace-Delivery` | The delivery's number, the same when it is sent again. |
| `X-Brace-Signature` | `sha256=` and the HMAC-SHA256 of the raw body with the webhook's secret. |

Check the signature before trusting the call. The secret is on the webhook in the admin.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
const ok = signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

[Automations](automations.md) can call other addresses too. Those calls are listed and retried the same way,
and are not signed.

## Private addresses

Webhooks and automations call public addresses only. A URL whose host is, or resolves to, a loopback,
private (`10.x`, `172.16–31.x`, `192.168.x`, `fc00::/7`), link-local (`169.254.x`, `fe80::/10`, the cloud
metadata address `169.254.169.254`), carrier-grade NAT or reserved address is refused, and the try is logged
with the reason. A redirect isn't followed: a `3xx` answer counts as a failure. The call goes to the address
that was checked, so a name can't resolve to a public address for the check and to a private one for the call.
These calls don't use `HTTP_PROXY` or `NODE_USE_ENV_PROXY`, since a proxy would resolve the name itself: a
server that reaches the internet only through an egress proxy can't send them.

For an intranet, where the receiver is on your own network, allow them in the config:

```ts
export default defineConfig({
  webhooks: { allowPrivate: true },
  // …
});
```

The same switch applies to oEmbed lookups of [embeds](content-model.md#embeds) and the images of a
WordPress import.

## Retries

A call that doesn't get a `2xx` answer within 10 seconds is tried again after 1 minute, 5
minutes, 30 minutes and 2 hours, then marked failed. The admin can send any delivery again.
Calls are made by the brace-cms process; ones still waiting when it stops are sent when it
starts again.

Finished deliveries (delivered, or failed after the last try) are deleted with their tries after 30 days; a
pending one never is. Set `webhooks: { keepDays: 90 }` to change that, or `keepDays: false` to keep them all.

## Cache purges

When `cache.purge` is set ([Purging a CDN](api.md#purging-a-cdn)), the requests that tell the CDN to purge are
deliveries in the same queue, with the event `cache.purge` and the tags as their payload. They are retried,
logged and dropped like the others. The CDN's token isn't in them: it is read from the environment each time one
is sent. Unlike webhooks they may reach a private address, which you set in the config yourself.

The endpoints are in the [API reference](api.md#webhooks).
