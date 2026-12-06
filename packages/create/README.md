# @brace-cms/create

Starts a new [brace-cms](https://www.npmjs.com/package/@brace-cms/cms) project.

```sh
npm create @brace-cms@latest my-site
```

It asks a few questions (a template, whether to add example content, which extras you want), writes the
project, installs it and fills it with the example content. Then:

```sh
cd my-site
npm run dev
```

Open http://localhost:4000 and create the first admin account.

For scripts and CI, every question has a flag, and `--yes` takes the defaults without asking:

```sh
npm create @brace-cms@latest my-site -- --template blog --no-example --features docker,images --yes
```

Run it with `--help` for the list. Needs Node 24 or later. MIT licensed.
