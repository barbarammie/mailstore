# Mailstore

A self-hosted archive for Gmail that **keeps what you delete**. Every message is stored locally
(original `.eml`, compressed), searchable, and exportable. When you trash or delete mail in
Gmail, the archived copy moves to a local **Trash** instead of disappearing or silently
staying in your mail.

Built with Nuxt 4, Nuxt UI, SQLite (Drizzle ORM, FTS5 search) and Vitest. Runs in a container
on amd64 or arm64 (Raspberry Pi).

## How deletes are handled

| In Gmail | In Mailstore |
|---|---|
| Message is in your mailbox | Archived (All mail, Inbox, labels…) |
| Moved to Gmail's trash | **Trash › In Gmail trash** |
| Taken out of Gmail's trash | Back in the archive |
| Deleted for good (30-day purge, "Empty trash", "Delete forever") | **Trash › Gone from Gmail**, copy kept |

- Mailstore asks for **read-only** Gmail access; it can never change or delete anything in Gmail.
- Restoring a message in Mailstore pins it to the archive, whatever Gmail does afterwards.
- Only "Delete forever" / "Empty" in Mailstore removes mail from the archive.
- Spam and drafts are not archived.
- Sync uses Gmail's change history every 15 minutes. Weekly (or when the history expired
  because the app was off for over a week) it compares the complete id list with Gmail, so
  missed changes are always caught. You can start that comparison yourself with **Full sync**.
- Known limit: a message that arrives *and* is deleted between two syncs is never archived.

More detail in [docs/sync.md](docs/sync.md).

## Google setup (once)

Gmail access needs your own OAuth client:

1. In [Google Cloud Console](https://console.cloud.google.com/) create a project and enable the **Gmail API**.
2. **Google Auth Platform › Branding**: publishing requires a homepage and a privacy policy URL. This
   repository publishes them from [docs/site](docs/site) with GitHub Pages (workflow
   `.github/workflows/pages.yml`; set *Settings › Pages › Source* to *GitHub Actions*):
   - Homepage: `https://<username>.github.io/mailstore/`
   - Privacy policy: `https://<username>.github.io/mailstore/privacy.html`
   - Authorised domain: `<username>.github.io`

   Leave the logo empty: uploading one requires verification.
3. **Audience**: user type *External*, then **Publish app** (status *In production*). In *Testing*
   status Google expires refresh tokens after 7 days. An unverified app works fine for your own
   accounts; you click through a warning once.
4. **Data access**: add the scope `https://www.googleapis.com/auth/gmail.readonly`.
5. **Clients › Create client › Web application** and add the redirect URIs you need:
   - `http://localhost:3000/api/auth/google/callback` for local development
   - `http://localhost/api/auth/google/callback` for the copy/paste flow (plain http on a LAN address, e.g. a Pi)
   - `https://mail.example.com/api/auth/google/callback` if you serve the app over HTTPS
6. Put the client id and secret in `.env` (see [.env.example](.env.example)).

**Copy/paste sign-in:** Google only redirects to `https://` or `http://localhost`. When you open
Mailstore on e.g. `http://192.168.1.20:3000`, Google sends you to `http://localhost/...` after
signing in, which shows an error page. Copy that URL from the address bar into the dialog in
Mailstore. Behind HTTPS (reverse proxy, Tailscale Serve) the redirect just works.

## Fast first import (IMAP)

The Gmail API allows new Google Cloud projects only 6,000 quota units per minute per user,
about 100 message downloads per minute. A large first sync therefore takes hours. **Fast import**
on the account card downloads the mailbox over IMAP instead, which has no per-minute limit
(only Gmail's daily IMAP download cap of roughly 2.5 GB):

1. Turn on 2-Step Verification for the Google account.
2. Create an app password at <https://myaccount.google.com/apppasswords>.
3. Click **Fast import** and paste it.

A large mailbox can hit Gmail's daily IMAP limit: the import then stops with a message saying
so, keeps everything it downloaded, and a new **Fast import** the next day continues with what is
missing. **Stop** on the account card ends any running sync or import (nothing is lost), and Fast
import stops a running regular sync by itself.

By default the app password is used for that import only and never stored; delete it in Google
afterwards. Tick **Remember** to keep it (encrypted with `NUXT_SECRET_KEY`, like the Google
token): the first sync, the weekly comparison and **Full sync** then download over IMAP too, and
**Fast import** starts without asking. An app password gives full access to the mailbox, even
though Mailstore only reads; **Forget** in the dialog removes it, and when Gmail rejects it
(deleted or revoked) Mailstore removes it and continues through the API. Folders are opened
read-only (`EXAMINE`) and messages are fetched with `BODY.PEEK`, so nothing in Gmail changes,
not even the read state. Afterwards the API sync takes over. Gmail categories (Promotions,
Social, …) are not available over IMAP; a Full sync with "refresh labels" adds them later.

## Run with Docker

```sh
cp .env.example .env      # fill in NUXT_SECRET_KEY and the Google client
docker compose up -d --build
```

Open http://localhost:3000, go to **Accounts & sync** and add your Gmail account. The first sync
downloads everything (roughly 20–50 messages per second; large mailboxes take a few hours).

For a Raspberry Pi, build there (`docker compose up -d --build`) or cross-build:
`docker buildx build --platform linux/arm64 -t mailstore:latest .`

**Backups:** everything lives in the `/data` volume: `mailstore.db` (SQLite, WAL mode) and
`blobs/` (one zstd-compressed `.eml` per message). Stop the container or use
`sqlite3 mailstore.db ".backup backup.db"` for a consistent database copy.

## Development

```sh
pnpm install
pnpm dev            # http://localhost:3000, data in ./data
pnpm test           # sync engine, trash rules, search, export
pnpm lint
pnpm typecheck
```

`pnpm demo:seed` creates a fake mailbox in `./data-demo` (run with `NUXT_DATA_DIR=./data-demo pnpm dev`)
for working on the UI without a Google account.

Database changes: edit `server/db/schema.ts`, run `pnpm db:generate --name <change>`; migrations
in `drizzle/` are applied on server start. The FTS5 table is defined by hand in `drizzle/0001_fts.sql`.

## Layout

| Path | Contents |
|---|---|
| `app/` | Pages and components (Nuxt UI dashboard) |
| `server/api/` | Thin HTTP handlers |
| `server/sync/` | Sync engine (initial, incremental, reconcile), runner, Gmail provider |
| `server/services/` | Storage (blobs, ingest), trash rules, search, rendering, export, accounts |
| `server/db/` | Drizzle schema and client |
| `tests/` | Vitest suites; `tests/fixtures/fake-provider.ts` is an in-memory Gmail |
