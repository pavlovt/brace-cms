# Working on this repo

- Every user-visible change adds a line under `## Unreleased` in the root CHANGELOG.md (Added, Changed, Fixed,
  Docs, Infrastructure), naming the part it touches (API, admin, CLI, schema), plus a changeset for
  packages/brace-cms/CHANGELOG.md. Commit links are added for earlier commits, since a commit can't name its own
  hash. When the version is bumped, rename `## Unreleased` to `## x.y.z - YYYY-MM-DD` and add a new empty
  `## Unreleased` above it.
