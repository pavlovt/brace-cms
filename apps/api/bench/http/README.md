# Load over HTTP

`pnpm bench` times one request after another inside of the process. This sends them over HTTP, with many
connections, from a process of its own. `node:sqlite` is synchronous, so a slow statement holds up every other
request, and only this shows it.

    pnpm bench:http                                   # 10,000 posts, all variants, 5 rounds of 10 s
    pnpm bench:http -- --size=1000000 --profile       # a million posts, and a CPU profile of each request
    pnpm bench:http -- --only=list,mixed --rounds=1 --duration=2 --variants=hino

It compares three variants. Each has a folder of its own under `--data`, and all start in the same way:

- `hino`: the code of this checkout, with the Hino it has installed.
- `hino-0.29`: the same code with Hino 0.29.0, from the git history, without `bodyLimit: false`, which 0.29 does
  not know.
- `hono`: the branch `main`, on plain Hono, installed from its own lockfile. It gets only the requests whose code and
  statements are the same on both branches. `requests.ts` says which are not, and why, such as a page after a cursor,
  which this branch reads in another way. Compare again when a branch changes them. Its database is the one that
  the first variant made, with the same indexes.

`mixed` is all the reads that every variant answers with the same code, by their weight, without those that read
every row on purpose.

| Option | Default | |
| --- | --- | --- |
| `--size` | 10000 | posts; everything else grows with them (`countsOf` in `seed.ts`) |
| `--variants` | all | the first is what the others are compared with |
| `--only` | all | names of requests, or `mixed`, with commas and no space behind them: `--only="list, no total,search"` |
| `--rounds`, `--duration`, `--warmup` | 5, 10, 3 | rounds, and seconds. `--rounds=0` only lists the statements |
| `--connections` | 64 | |
| `--rate` | | requests per second. Without it, each connection sends the next request when it has an answer |
| `--seed` | 1 | the start value of the data and of the order of the requests |
| `--profile` | | a CPU profile of each request, with the shares of the CMS, Hino, Hono, `node:sqlite` and others |
| `--port` | any | the first port of the servers. A fixed one may be taken: Windows gives those from 49152 to clients |
| `--data` | `brace-cms-bench` in the temporary folder | data, copies, variants and results. `--fresh` makes the data again |

The database of a size is made once and kept for ten days: a million posts take a while and much of the disk.
Every run works on a copy for each variant, and what the writes add, change or drop is undone after each round.
Webhooks are answered inside of the process, so nothing leaves the machine.

The variants have to give the same answers. The run compares the bodies of up to five requests of each read before the
first write, after the writes were undone, after the warm-up and at the end: `hono` for what it is measured with, the
other two for all but `who am I` and the audit log, which name what each server made itself. A difference stops the
run; at the end it makes the result INVALID.

Before the rounds, each request is sent once to a server that lists its statements with their query plans. The run
reports a table that is read whole, a sort without an index, a statement that ran five times or more, and one that
held up the process for 20 ms or more.

Requests that read every row on purpose (`scans` in `requests.ts`) are listed, and put under load only when `--only`
names them. With 100,000 posts `search` runs into the generator's limit of 30 seconds with 64 connections: use
`--connections=32`. With a million posts some others take seconds too, such as `search` and `where an author is used`: with
64 connections they run into the generator's limit of 30 seconds, and the table says INVALID. Give those fewer
`--connections`, and longer rounds. The first start with a million posts took 19 minutes on a busy computer, and
each variant needs 20 GB for its copy.

The table shows the median of the rounds with half of the way from the lowest to the highest behind it. Where the
rounds of two variants overlap, there is no difference. The JSON in `<data>/results` has every round, the machine,
the versions, the commits and the date. Use a computer that does nothing else, and at least five rounds.

In a profile, `measurement` is the counter around each statement, and `node:sqlite` includes the triggers of a write.

The application runs through `tsx`, from its sources, so that a profile can tell the CMS from its packages. In the
published package they are one file.
