# Media

Uploads, attachments, files in rich text, private files, alt text, focal points and resized images.

## The library

Files are uploaded on the admin's **Media** page, by dragging them in or choosing them, or from
an upload field's picker. They are stored in an `uploads` folder next to the database, one folder
per file (or in a [bucket](#object-storage)), and listed in the database with their type, size, image size, alt text and focal
point.

An `upload` field stores media ids:

```ts
{ name: 'cover', type: 'upload', mimeTypes: ['image/*'] },
{ name: 'attachments', type: 'upload', many: true },
```

`mimeTypes` limits what may be picked: `image/*` for any image, or exact types such as
`application/pdf`. With `depth=1`, the API replaces the ids with the files' details:

```json
{ "id": "…", "filename": "sea.jpg", "mimeType": "image/jpeg", "size": 248113, "width": 1200, "height": 800,
  "alt": "The sea at sunset", "focalX": 0.75, "focalY": 0.3, "url": "/uploads/…/sea.jpg", "createdAt": "…",
  "private": false }
```

`url` is relative to the brace-cms server.

## Attachments

A field for several files of any kind is a list of attachments:

```ts
{ name: 'attachments', type: 'upload', many: true },
```

`npm create @brace-cms` puts this field in the pages and posts it makes. In the admin the files are listed
with their name, size and type. Choose them from the library, or drop files from your computer onto the
field: each is uploaded to the library and attached. This works for every upload field; a field for one
file takes the first one dropped. An image needs alt text before it can be attached, so a dropped image
without any waits in the library.

### A download list

Ask for the entry with `depth=1`, and the field holds the files' details. `url` is relative to the
brace-cms server, so put the server's address in front of it:

```ts
const CMS_URL = 'https://cms.example.com';
const post = await fetch(`${CMS_URL}/api/posts/${id}?depth=1`).then((res) => res.json());

const size = (bytes: number) =>
	new Intl.NumberFormat('en', { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 0 }).format(bytes / 1024);

const html = `<ul>${post.attachments
	// a file that was deleted, or a private one the caller isn't given, is null
	.filter((file) => file)
	.map((file) => `<li><a href="${new URL(file.url, CMS_URL)}" download>${file.filename}</a> (${size(file.size)})</li>`)
	.join('')}</ul>`;
```

Files that aren't pictures, video or audio are always sent as downloads (`Content-Disposition: attachment`).

## Files in rich text

The rich text editor's toolbar has two tools for files:

- **Image** picks an image from the library and asks for its alt text, which is kept with the text (the
  library's own alt text is the suggestion). With an image selected, the tool changes its alt text.
- **Link to a file** links the selected words to a file of the library, or puts the file's name in as a link.

A file pasted or dropped into the text is uploaded to the library first: an image is put in once its alt text
is given, and any other file becomes a link.

An image is stored as a node of the [document tree](content-model.md#rich-text), and a link to a file is an
ordinary link to its `/uploads/…` address:

```json
{ "type": "image", "attrs": { "media": "<id>", "src": "/uploads/<id>/sea.jpg", "alt": "The sea", "width": 1200, "height": 800 } }
```

The API takes only an image of the library that the site may see: `src` must be that file's own address, and
alt text is required. `renderRichText` writes it as `<img src alt width height loading="lazy">`. On a site
served from another address than brace-cms, give it the server's address, which goes in front of images and
of links to files:

```ts
renderRichText(post.body, { uploads: 'https://cms.example.com' });
```

A file that a text shows or links to counts as used, so it [can't be deleted](#how-files-are-served) until
the text lets go of it. Private files can't be shown in a text.

## Private files

A file can be private: for members, or for [what you sell](shop.md#digital-downloads). Tick **Private** in the
file's details or when uploading, or send `private=1` with the upload, or `PATCH /api/media/:id` with
`{ "private": true }`.

- **A private file isn't served at its plain address.** `/uploads/<id>/<filename>` answers `404`. It opens
  only through a signed link for that one file, `/uploads/<id>/<filename>?expires=<time>&sig=<signature>`,
  which stops working between one and two hours after it was made. Resized copies (`&w=800`) need the same
  signature. The answer is sent with `Cache-Control: private, no-store`.
- **Only those who may change media see private files in the library** (`GET /api/media` and the rest),
  with the signed link as `url`. `private=1` or `private=0` lists one kind alone. To everyone else the file
  isn't there.
- **`depth` gives a link to signed-in callers only**: a user, an API key, a signed-in
  [visitor](visitors.md) or a hook, who may read the entry and the field the file is in. For an anonymous
  request, and for a preview link, the file is `null`, as if it had been deleted, so a response that a CDN may
  keep never holds a link. "For members only" therefore means: put the file in an entry or a field that only
  members may read, and fetch the entry with the member's token.
- **A site that renders without a key shows no private files.** Fetch with the visitor's token, or with a read
  key on the server, and pass the links on only to those who should have them: a link works for anyone who
  has it, until it expires.
- **A field for private files only:** `{ name: 'handout', type: 'upload', private: true }` offers only private
  files in the picker, makes the files uploaded from it private, and refuses a public file (`not_private`).
  A field without `private` takes both kinds.
- **A private image is never sent to an AI provider** for alt text (`409 private_file`), and private files
  can't be shown in rich text.

Three things to know:

- **Making a file private doesn't take back copies** that browsers, CDNs or people already have: while it
  was public it was sent with a year-long cache lifetime. Upload files that must stay private as private.
- **Don't serve the `uploads` folder with a web server of your own** (an nginx `alias`, a static host):
  that would hand out private files, and their resized copies, to anyone. Let brace-cms serve `/uploads/…`,
  which is also how a [bucket](#object-storage) stays private.
- **The links are signed with a secret kept in the database** (the `media_secret` setting), made on first
  use. Deleting that row and restarting brace-cms ends every link made before.

## Alt text and focal points

Open a file in the library to give it alt text, which describes the image for people who can't
see it. An image without alt text can be uploaded, but can't be used in an entry until it has
some; the library marks the ones that need it.

Click the image to set its focal point, the part that must stay in view when it is cropped.
Resized images use it.

## How files are served

- **Anyone can read public files and their details.** The ids are random, and websites need images
  without a key. Uploading, changing and deleting need a session, or a read-write key that may
  use `media`. [Private files](#private-files) open only through signed links.
- **The bytes decide what a file is.** PNG, JPEG, GIF, WebP and SVG are recognised from their
  content, whatever their name; a file that claims to be an image and isn't is refused.
- **Files can't run scripts on your domain.** Images, video and audio are shown in the browser
  under a `sandbox` Content-Security-Policy, so an SVG opened on its own can't run scripts.
  An SVG is sent inline only when the browser asks for it as an image (`Sec-Fetch-Dest: image`,
  as for `<img>` and CSS); opened on its own, it is a download.
  Everything else is sent as a download, and every file gets `X-Content-Type-Options: nosniff`.
- **Size limit:** 20 MB by default; set `media: { maxSize }`, in bytes, in the config.
- **A file that entries use can't be deleted.** `DELETE /api/media/:id` answers `409`
  `{ error: 'referenced', total, docs }` and keeps the file. It looks at every `upload` field and every rich
  text (the images in it and its links to files), at any depth
  (groups, lists, blocks) and in any locale, in drafts, published copies and entries in the trash (a restored
  entry would otherwise lose its image). `docs` lists the entries the caller may read (`collection`, `id`,
  `title`, `status`, and the `fields` that hold the file; `status` is `trashed` for the trash), and `total`
  counts all of them, so the admin shows the ones to change first. Remove the file from them, or empty the
  trash, and delete it again. The media library shows the list when a delete is refused.

## Resized images

Install [sharp](https://sharp.pixelplumbing.com) next to brace-cms:

```sh
npm install sharp
```

Then add a query to a JPEG, PNG or WebP image's URL:

```html
<img src="/uploads/…/sea.jpg?w=800&format=webp" alt="…">
<img src="/uploads/…/sea.jpg?w=400&h=400" alt="…">  <!-- a square, cropped around the focal point -->
```

| Query | Does |
|---|---|
| `w`, `h` | Width and height, 1 to 4000 pixels. With only one, the image keeps its shape. Images are never made larger. |
| `fit` | With both sizes: `cover` (the default) fills the box and crops around the focal point; `inside` fits the whole image in it. |
| `format` | `webp`, `avif`, `jpeg` or `png`. |

Each copy is made once and kept in the file's `variants` folder, up to 30 per file; others are
made each time they are asked for. Photos taken sideways are turned the right way up first.

Browsers keep a file and its copies for a year. A copy cropped to `cover` follows the focal point,
which can be moved, so it is kept for a day.
Without sharp, the original is sent, and brace-cms says once that sharp is missing. SVG and GIF
are always sent as they are.

The endpoints are in the [API reference](api.md#media).

## Object storage

Files can live in an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO) instead of the
`uploads` folder, which suits hosts where the disk is lost on every deploy:

```ts
media: {
	storage: {
		type: 's3',
		bucket: 'my-site-files',
		endpoint: 'https://<account>.r2.cloudflarestorage.com', // default: https://s3.<region>.amazonaws.com
		region: 'auto', // default: us-east-1
		accessKeyId: process.env.S3_KEY_ID!,
		secretAccessKey: process.env.S3_SECRET!,
		pathStyle: true, // default; false puts the bucket in the host name
	},
},
```

- **Keys** are `<id>/<filename>`, the layout of the `uploads` folder. To move existing files, copy that
  folder into the bucket, for example with `aws s3 sync uploads s3://my-site-files`. There is no
  migration command.
- **Files still come from brace-cms**, at the same `/uploads/…` URLs and with the same headers, so the
  bucket stays private. They are streamed through the server.
- **Resized images** need sharp as before. The original is fetched once into a `cache` folder next to the
  database, and variants are kept there. The folder can be deleted at any time.
- A bucket that refuses or can't be reached gives `502` `storage_failed`. Deleting a file removes it from the
  bucket first, so a failed delete leaves it listed.
- Uploads are signed with AWS Signature Version 4, with no SDK. Not supported: presigned or multipart
  uploads (files are limited by `maxSize`, 20 MB by default) and public bucket URLs.
- Backups cover the database, not the bucket: use the bucket's own versioning or replication.

## Folders and tags

A file can be in one folder, such as `blog/2026`, and have up to 20 tags. Both are labels: moving a
file never changes its URL. Set them in the media library, or with `PATCH /api/media/:id`
(`folder`, `tags`); an upload takes a `folder` field.

`GET /api/media` takes `folder=blog` (that folder alone), `folder=blog/` (with its subfolders),
`folder=` (files in none) and `tag=`; `q` also matches folders and tags. `GET /api/media/folders` and
`GET /api/media/tags` list those in use. A folder exists while files are in it.
