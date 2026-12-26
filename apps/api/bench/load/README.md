# The load generator of Hino

A copy of `bench/load` of https://github.com/pavlovt/hino at commit `3ae8e6a` (2026-12-26, before its review was
finished). It knows nothing of a framework. Nothing here is changed, and Biome leaves the folder alone, so a newer
version replaces these files as they are:

    git -C <hino> show <commit>:bench/load/<file>.ts > apps/api/bench/load/<file>.ts

`../http` uses `runLoad`, `random`, `startServer`, `serveProbe` and `sharesOf`.
