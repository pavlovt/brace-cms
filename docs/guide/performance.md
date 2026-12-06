# Performance

What to expect from brace-cms as the content grows, and what to do when something is slow.

## How fast it is

`pnpm bench` seeds a temporary database with 1,000, 10,000 and 100,000 posts and times the common requests in
process, so network and the admin are not included. It lives in `apps/api/bench` and takes under a minute;
`pnpm bench -- --sizes=1000,10000` picks the sizes. These are medians and 95th percentiles in milliseconds on
a laptop, with an index on the sorted and filtered fields (the `rank` and `category` fields use `index: true`),
so read them as a guide, not a promise:

The benchmark also reads the query plan of every statement a request runs, and fails when one scans a whole table or
sorts without an index (apart from a short list of known cases in `bench.ts`), so a new full scan is caught before it ships.

| Request (median / p95, ms) | 1,000 posts | 10,000 posts | 100,000 posts |
|---|---|---|---|
| list, first page | 0.4 / 0.7 | 0.5 / 0.6 | 2.5 / 3.0 |
| list, sorted by an indexed field | 0.3 / 0.4 | 0.5 / 0.6 | 2.4 / 2.8 |
| where on an indexed field | 0.4 / 0.5 | 0.7 / 1.2 | 6.1 / 8.0 |
| page 50 | 0.3 / 0.8 | 0.5 / 0.6 | 2.4 / 2.9 |
| cursor from the middle | 0.3 / 0.4 | 1.6 / 1.7 | 7.2 / 8.1 |
| list, no total | 0.2 / 0.2 | 0.2 / 0.9 | 0.2 / 0.3 |
| search | 0.6 / 0.7 | 1.3 / 2.0 | 7.0 / 7.3 |
| list with depth=2 | 0.5 / 0.5 | 0.7 / 0.8 | 2.7 / 3.3 |
| where an author is used (on delete) | 0.5 / 0.6 | 3.8 / 4.1 | 39 / 47 |
| read one | 0.1 / 0.4 | 0.0 / 0.2 | 0.0 / 0.1 |
| create | 0.4 / 0.7 | 0.4 / 0.4 | 0.3 / 0.7 |
| patch | 0.4 / 0.4 | 0.4 / 0.9 | 0.4 / 0.8 |

What the numbers show:

- A list's `total` has to count every match, which is most of the cost at 100,000 entries. `?total=0` skips it.
- Deep pages by number cost more the deeper they go; walk a long list with [`after`](api.md#paging).
- Search reads more rows than a list does, but stays in the milliseconds at this size.
- Writes cost the same at any size.
- Finding what points to an entry (done when you delete it, and for "used in") reads every entry of the
  collections that can point to it, so it grows with them: 39 ms at 100,000.

## When something is slow

- Put `index: true` on the fields you filter or sort by. See [content model](content-model.md).
- Let a CDN keep public reads with [`cache`](api.md#caching); revalidating costs a `304` and no body.
- The server warns about slow requests and statements; see [deployment](deployment.md#slow-requests).
- `database.synchronous` trades the last commits in a power cut for faster writes; see
  [deployment](deployment.md#writes-and-a-power-cut).
