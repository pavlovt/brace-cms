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
| list, first page | 0.4 / 0.7 | 0.5 / 0.7 | 2.6 / 3.0 |
| list, sorted by an indexed field | 0.3 / 0.4 | 0.5 / 0.5 | 2.5 / 2.9 |
| where on an indexed field | 0.4 / 0.7 | 0.7 / 0.9 | 6.2 / 7.2 |
| page 50 | 0.3 / 0.8 | 0.5 / 0.5 | 3.4 / 5.8 |
| cursor from the middle | 0.3 / 0.5 | 0.8 / 0.9 | 7.5 / 8.0 |
| list, no total | 0.2 / 0.3 | 0.2 / 1.1 | 0.2 / 0.3 |
| search | 0.6 / 0.8 | 1.3 / 1.5 | 7.0 / 7.3 |
| list with depth=2 | 0.5 / 0.9 | 0.7 / 1.0 | 2.7 / 3.2 |
| where an author is used | 0.2 / 0.3 | 0.8 / 1.5 | 4.9 / 5.6 |
| read one | 0.1 / 0.1 | 0.0 / 0.1 | 0.0 / 0.1 |
| create | 1.1 / 2.2 | 0.4 / 1.0 | 0.3 / 0.7 |
| patch | 0.8 / 1.0 | 0.4 / 0.5 | 0.4 / 0.7 |

What the numbers show:

- A list's `total` has to count every match, which is most of the cost at 100,000 entries. `?total=0` skips it.
- Deep pages by number cost more the deeper they go; walk a long list with [`after`](api.md#paging).
- Search reads more rows than a list does, but stays in the milliseconds at this size.
- Writes cost the same at any size.
- Finding what points to an entry (done when you delete it, and for "used in") reads a table of references that is
  kept up to date on save, so it costs what the matches cost: the 5 ms above is for an author with a thousand posts.

## Large imports

`brace-cms import` checks the whole file before it takes the database's write lock, and writes everything in one
transaction, so a file with a problem changes nothing. The writes still hold the lock, and the server waits for it
for up to five seconds: import a very large file when the server is quiet.

## When something is slow

- Put `index: true` on the fields you filter or sort by. See [content model](content-model.md). Unique fields
  (slugs included) and the `parent` of a tree are indexed without it.
- Let a CDN keep public reads with [`cache`](api.md#caching); revalidating costs a `304` and no body.
- The server warns about slow requests and statements; see [deployment](deployment.md#slow-requests).
- `database.synchronous` trades the last commits in a power cut for faster writes; see
  [deployment](deployment.md#writes-and-a-power-cut).
