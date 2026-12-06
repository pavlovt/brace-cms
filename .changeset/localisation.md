---
"@brace-cms/cms": minor
---

Localisation: `localization: { locales }` in the config and `localized: true` on a field store a value per language. The API reads one with `?locale=bg&fallback=en` (the default locale's plain value without `locale`, the maps with `locale=all`), and a write with `?locale=bg` changes only that language. The admin gets language tabs that show which translations are missing or out of date, and Arabic and other right-to-left fields run right to left. Slugs and unique fields are unique per language. `locales` is now a reserved collection slug, and `onPreview` passes the `locale` being edited.
