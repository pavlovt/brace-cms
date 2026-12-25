# Security policy

## Reporting a vulnerability

Please report a security problem in private, not in a public issue, discussion or pull request.

- **GitHub:** open the [Security tab](https://github.com/pavlovt/brace-cms/security) of this repository and choose
  **Report a vulnerability**. The report is visible only to you and the maintainer.
- **E-mail:** if you can't use GitHub, write to the maintainer's address on the
  [npm page of `@brace-cms/cms`](https://www.npmjs.com/package/@brace-cms/cms).

A report is easiest to act on when it says:

- the version of `@brace-cms/cms` (or the commit) it was found in;
- who can do it: a visitor without an account, a role, an API key and its scope;
- the steps or a small script that shows it, against a server of your own;
- what it leads to, and what you did not check.

Test only on your own installation, never on someone else's site.

## What to expect

- An answer within a few days that says whether the report is confirmed.
- A fix in a new release of `@brace-cms/cms` and `@brace-cms/create`, with a line in
  [CHANGELOG.md](CHANGELOG.md) that starts with "Security:".
- Credit in the changelog and the advisory if you want it, under the name you give.
- A CVE through a GitHub security advisory where the problem calls for one.

Please keep the report private until the fixed release is on npm.

## Supported versions

Fixes go into the latest release on npm. Older versions are not patched: the fix is to update.

## Scope

In scope: the code of this repository as published in `@brace-cms/cms` and `@brace-cms/create`: the API, the
admin, the CLI and the schema.

Out of scope: a site's own configuration (an `access` rule that opens more than its owner meant, for one), the
examples when run as they are on the open internet, and problems in a dependency that can't be reached through
brace-cms: report those to the dependency.

The rules the code follows, and the audit they came from, are in [AGENTS.md](AGENTS.md) and
[docs/audit.md](docs/audit.md).
