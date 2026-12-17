# Performance

What to expect from brace-cms as the content grows, and what to do when something is slow.

## How fast it is

`pnpm bench` seeds a database file (WAL, in a temporary folder that is removed afterwards) with 1,000, 10,000 and
100,000 posts and times the common requests in process, so network and the admin are not included. It lives in `apps/api/bench` and takes under a minute;
`pnpm bench -- --sizes=1000,10000` picks the sizes. These are medians and 95th percentiles in milliseconds on
a laptop, with an index on the sorted and filtered fields (the `rank` and `category` fields use `index: true`),
so read them as a guide, not a promise (the figures are from a file-backed database, so they are higher than an
in-memory one gives):

The benchmark also reads the query plan of every statement a request runs, and fails when one scans a whole table or
sorts without an index (apart from a short list of known cases in `bench.ts`), so a new full scan is caught before it ships.

| Request (median / p95, ms) | 1,000 posts | 10,000 posts | 100,000 posts |
|---|---|---|---|
| list, first page | 0.4 / 0.6 | 0.4 / 0.9 | 9.8 / 11 |
| list, sorted by an indexed field | 0.3 / 0.5 | 0.4 / 0.5 | 10 / 13 |
| where on an indexed field | 0.4 / 0.5 | 3.5 / 3.8 | 31 / 48 |
| page 50 | 0.3 / 1.0 | 0.5 / 1.0 | 10 / 12 |
| cursor from the middle | 0.4 / 0.7 | 2.9 / 3.2 | 27 / 34 |
| list, no total | 0.2 / 0.3 | 0.2 / 0.2 | 0.2 / 0.4 |
| search | 0.9 / 1.4 | 1.7 / 2.7 | 8.1 / 8.8 |
| list with depth=2 | 0.5 / 0.8 | 0.7 / 1.0 | 11 / 15 |
| where an author is used | 0.2 / 0.5 | 0.7 / 1.6 | 12 / 18 |
| read one | 0.1 / 0.1 | 0.0 / 0.1 | 0.0 / 0.1 |
| where on an unindexed field | 1.1 / 1.4 | 12 / 14 | 158 / 173 |
| create | 0.8 / 12 | 0.5 / 1.1 | 0.6 / 1.5 |
| patch | 0.5 / 1.0 | 0.4 / 0.5 | 0.5 / 0.6 |
| publish | 0.5 / 0.8 | 0.4 / 8.9 | 0.5 / 0.9 |
| create, then publish | 1.3 / 8.8 | 1.0 / 9.8 | 1.6 / 12 |
| sign in | 35 / 39 | 33 / 35 | 33 / 49 |
| session lookup | 0.1 / 0.2 | 0.0 / 0.1 | 0.0 / 0.1 |
| 10 reads and 2 patches at once | 3.6 / 21 | 5.5 / 6.9 | 103 / 145 |

What the numbers show:

- A list's `total` has to count every match, which is most of the cost at 100,000 entries. `?total=0` skips it.
- Deep pages by number cost more the deeper they go; walk a long list with [`after`](api.md#paging).
- Search reads more rows than a list does, but stays in the milliseconds at this size.
- Writes, publishing and a sign-in cost the same at any size. A sign-in takes about 30 ms because the password is
  hashed on purpose; looking up a session costs nothing measurable.
- A filter on a field without `index: true` reads every entry of the collection: about 160 ms at 100,000 posts,
  against 3 to 30 ms with an index. The benchmark does not check the query plan of that one request.
- The last row sends ten list requests and two patches together. This server runs one request at a time, so it
  shows the wait of a read queued behind a write and slow reads, not parallel work; it grows with the list's cost.
- Finding what points to an entry (done when you delete it, and for "used in") reads a table of references that is
  kept up to date on save, so it costs what the matches cost: the 12 ms above (100,000 posts) is for an author with a thousand posts.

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
