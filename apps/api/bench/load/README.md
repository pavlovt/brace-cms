# The load generator of Hino

A copy of `bench/load` of https://github.com/pavlovt/hino as released with Hino 0.46.0. It knows nothing of a framework. Nothing here is changed, and Biome leaves the folder alone, so a newer
version replaces these files as they are:

    git -C <hino> show v0.46.0:bench/load/<file>.ts > apps/api/bench/load/<file>.ts

`../http` uses `runLoad`, `problemsOf`, `random`, `startServer`, `serveProbe` and `sharesOf`.
