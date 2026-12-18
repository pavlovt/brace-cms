# Forms

Contact, sign-up and feedback forms for your site, without another service. Visitors send them to
brace-cms; editors read them in the admin.

## Describe a form

Forms are listed next to the collections, in `cms.config.ts`, with the same field types and checks:

```ts
export default defineConfig({
	collections: [/* … */],
	email: {
		from: 'website@example.com',
		smtp: { host: 'smtp.example.com', user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
	},
	forms: [
		{
			slug: 'contact',
			label: 'Contact',
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'email', type: 'email', required: true },
				{ name: 'message', type: 'textarea', required: true },
			],
			notify: { to: ['team@example.com'] },
			autoReply: { field: 'email', subject: 'We got your message', text: 'We will answer soon.' },
			retentionDays: 180,
		},
	],
});
```

| Option | Does |
|---|---|
| `slug` | The name in `POST /api/forms/<slug>`. |
| `fields` | Any field type but `upload`, `relation`, `slug`, `embed` and `money`; none can be `unique`, `localized` or have access rules. |
| `notify` | `{ to, subject? }`: an email with every value, answering to the form's first email field. |
| `autoReply` | `{ field, subject, text }`: a reply to the address the sender gave. The text is fixed, so nobody can use your form to send their own words to others. |
| `retentionDays` | Submissions older than this are deleted. |
| `store` | `false` sends the email and webhooks and stores nothing. |
| `rateLimit` | `{ max, minutes }` per address, default 5 in 10 minutes; `false` turns it off. |
| `captcha` | `{ provider: 'turnstile' \| 'hcaptcha', secret }`. |
| `redirect` | Where a plain HTML form is sent on to after it succeeds. |
| `hooks` | `beforeSubmit` and `afterSubmit`; see below. |

## Send it

A plain HTML form works as it is:

```html
<form action="https://cms.example.com/api/forms/contact" method="post">
	<input name="name" required>
	<input name="email" type="email" required>
	<textarea name="message" required></textarea>
	<!-- hidden from people; programs that fill in everything give themselves away -->
	<input name="_honeypot" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px">
	<button>Send</button>
</form>
```

Or send JSON with `fetch` (a site on another domain needs `cors`, see
[deployment](deployment.md#calling-the-api-from-other-sites)):

```js
const res = await fetch('https://cms.example.com/api/forms/contact', {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ name, email, message }),
});
```

The answer is `201 { id }` (`id` is null with `store: false`), or `303` to `redirect` for a form
post. Problems are `400 { error: 'invalid', issues }`, `400 { error: 'captcha' }`, `429` with
`Retry-After`, `413` over 100 KB, and `422 { error: 'cancelled', reason }` from a hook. Keys starting
with `_` are ignored; other unknown keys are refused. Groups, arrays and blocks need JSON.

## Spam

A filled `_honeypot` gets the usual answer, and nothing is stored or sent. The rate limit is kept in
memory. It counts by the sender's address: behind a proxy, set `trustProxy: true`, or everyone shares
the proxy's address and one sender can use up the limit for all.

For Cloudflare Turnstile or hCaptcha, set `captcha`, add the provider's widget to the form, and the
token it puts in the form is checked. With JSON, send it as `captcha`.

## Hooks

```ts
hooks: {
	beforeSubmit: [({ data, cancel }) => {
		if (data.message.includes('http://')) cancel('No links, please.');
	}],
	afterSubmit: [({ data, ctx }) => ctx.fetch('https://example.com/crm', { method: 'POST', body: JSON.stringify(data) })],
}
```

`beforeSubmit` may change the data, which is checked again, or refuse it. When an `afterSubmit` hook
fails, the submission is removed and nothing is sent; give it `onError: 'continue'` to keep it. The
other options are those of [hooks](hooks.md). Module hooks don't run for forms.

## Reading submissions

Admins and editors see **Forms** in the admin, and roles of your own with `forms: true`. There you
can filter, delete and export as CSV. The API does the same for a signed-in user:
`GET /api/forms`, `GET /api/forms/<slug>/submissions?where[field][op]=value&sort=-createdAt&page=1`
(add `format=csv`), and `GET` or `DELETE` one by id. API keys can't read submissions.

## Email

brace-cms speaks SMTP itself. Port 587 with STARTTLS is the default; `port: 465` uses TLS from the
start. A server that offers neither is refused, unless it is on the same computer. Check your
settings with:

```sh
brace-cms send-test-email you@example.com
```

A message that fails is tried again after 1 and 5 minutes, then logged to the console and the audit
log (`email.failed`). Retries are held in memory, so a restart loses them. Messages are plain text.

## What is kept

- Submissions don't store the sender's address or browser, and sending one writes nothing to the
  audit log. Deleting one in the admin is logged.
- With `store: false` nothing about a submission is written, with one exception: a webhook subscribed
  to `form.submit` keeps what it sent in its delivery log, as every webhook does.
- Submissions are not part of `brace-cms export`. Backups have them.
