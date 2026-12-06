---
"@brace-cms/cms": minor
---

Multi-site: `sites` in the config gives each site its own entries, settings and, if you like, languages, with `shared: true` on collections that all sites use. The API picks the site from `?site=shop`, then the request's host, then the first site, and the admin gets a site switcher. Media is per site or shared, roles can be limited to some `sites`, webhooks carry the `site`, and a per-site singleton's id becomes `settings:shop`. `sites` is now a reserved collection slug, and `preview` gets `{ site }` as a second argument.
