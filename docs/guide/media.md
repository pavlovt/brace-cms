# Media

Uploads, alt text, focal points and resized images.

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
  "alt": "The sea at sunset", "focalX": 0.75, "focalY": 0.3, "url": "/uploads/…/sea.jpg", "createdAt": "…" }
```

`url` is relative to the brace-cms server.

## Alt text and focal points

Open a file in the library to give it alt text, which describes the image for people who can't
see it. An image without alt text can be uploaded, but can't be used in an entry until it has
some; the library marks the ones that need it.

Click the image to set its focal point, the part that must stay in view when it is cropped.
Resized images use it.

## How files are served

- **Anyone can read files and their details.** The ids are random, and websites need images
  without a key. Uploading, changing and deleting need a session, or a read-write key that may
  use `media`.
- **The bytes decide what a file is.** PNG, JPEG, GIF, WebP and SVG are recognised from their
  content, whatever their name; a file that claims to be an image and isn't is refused.
- **Files can't run scripts on your domain.** Images, video and audio are shown in the browser
  under a `sandbox` Content-Security-Policy, so an SVG opened on its own can't run scripts.
  An SVG is sent inline only when the browser asks for it as an image (`Sec-Fetch-Dest: image`,
  as for `<img>` and CSS); opened on its own, it is a download.
  Everything else is sent as a download, and every file gets `X-Content-Type-Options: nosniff`.
- **Size limit:** 20 MB by default; set `media: { maxSize }`, in bytes, in the config.
- **A file that entries use can't be deleted.** `DELETE /api/media/:id` answers `409`
  `{ error: 'referenced', total, docs }` and keeps the file. It looks at every `upload` field, at any depth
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

Then add a query to a JPEG, PNG, WebP or AVIF image's URL:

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
