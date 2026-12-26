---
"@brace-cms/cms": patch
---

Large databases: the server no longer runs out of memory while it builds its indexes at the start. Pages after a cursor are fast however deep they are. The dashboard no longer reads every entry. So do the media library and the hourly clean-up of webhook deliveries.
