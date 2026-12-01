# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Mailstore: a self-hosted Gmail archive (Nuxt 4 + Nuxt UI 4, SQLite via Drizzle, Vitest) whose point is that mail trashed or deleted in Gmail is **kept** and moved to a local Trash. It only ever reads Gmail. Runs as a container (amd64/arm64, e.g. Raspberry Pi). User-facing behaviour is in [README.md](README.md); sync and trash rules in detail in [docs/sync.md](docs/sync.md).

## Commands

```sh
pnpm dev                     # http://localhost:3000, data in ./data (needs .env, see .env.example)
pnpm test                    # vitest run (all suites, ~1 s)
npx vitest run tests/integration/sync.test.ts -t "trash"   # one file / one test by name
pnpm lint                    # eslint (stylistic rules); pnpm lint:fix to fix
pnpm typecheck               # nuxt typecheck + tsc for tests/scripts (tsconfig.tooling.json)
pnpm db:generate --name <x>  # after editing server/db/schema.ts; migrations apply on server start
pnpm demo:seed [dir]         # fake mailbox in ./data-demo; run with NUXT_DATA_DIR=./data-demo pnpm dev
docker compose up -d --build # production container, data in the /data volume
```

CI (`.github/workflows/ci.yml`) runs `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` on every pull request and push to main, plus a `docker build` of the image (amd64, not pushed); keep them passing. The image uses Node 26, which no longer ships corepack, so the Dockerfile installs pnpm with npm.

## Architecture

**Layers.** `server/api/*` are thin h3 handlers. Logic lives in `server/services/*` and `server/sync/*`, which are plain TypeScript with relative imports and take a `Db` (and `BlobStore`) as arguments, so tests run in bare Node without booting Nuxt. Process-wide singletons and Nitro-dependent wiring (`useDb`, `useBlobs`, `useSyncDeps`, `providerFor`, `imapFor`, `oauthConfig`) live in `server/utils/` and are only used by handlers and plugins. The UI is a client-only SPA (`ssr: false`); the mailbox view state (account/folder/label/trash/search/open message) lives in the URL query (`app/composables/useMailbox.ts`).

**Storage.** `data/mailstore.db` (SQLite, WAL) holds metadata; the exact RFC822 bytes are content-addressed blobs `data/blobs/ab/cd/<sha256>.eml.zst` (`server/services/blobs.ts`). Full-text search is a contentless FTS5 table `messages_fts` (rowid = messages.id) created in the hand-written migration `drizzle/0001_fts.sql`, with a delete trigger; Drizzle does not know about it, so it is written with raw SQL in `server/services/ingest.ts` and queried in `server/services/query.ts`. Enum changes on `text` columns are TypeScript-only and need no migration.

**Trash model** (`server/services/trash.ts`, read this before touching message state). `gmail_status` records what Gmail says (`present` / `trash` / `gone`, `gone` is final); `state` (`active` / `trashed`) is derived by `deriveState()`: `removed_at` (local "Move to Trash") pins to trashed, `restored_at` (local restore) pins to active, otherwise trashed unless present. The Trash has three parts, selected with `trashKindWhere()`: in Gmail trash, gone from Gmail, removed by you (removed wins). Nothing deletes rows or blobs except `purge()`, and bulk purge only applies to messages already in the Trash.

**Sync** (`server/sync/`). `runner.ts` runs one sync per account at a time (in-process lock + a `sync_runs` row with progress) and picks the kind: `initial` (no history cursor), `incremental` (`history.list` since `accounts.history_id`), `reconcile` (weekly, or when Gmail's history expired), `full` (button), `import` (IMAP). `engine.ts`: reconcile lists only ids (all, TRASH, SPAM, DRAFT), diffs them with the archive in memory, downloads what is missing and moves the cursor; the cursor is taken *before* listing so changes during a long run are replayed. Spam and drafts are never archived. Everything is resumable: already-archived messages are never downloaded again. Runs are cancellable via an `AbortSignal` (`stopSync`), and `mapLimit` waits for in-flight work before rejecting. Runs left `running` by a restart are closed as interrupted on startup.

**Gmail API quota.** New Google Cloud projects get 6,000 units/min/user in Google's newer cost model (~100 `messages.get` per minute) and higher quotas need a paid tier. All calls for an account share an adaptive `RateLimiter` (`limit.ts`) keyed per account; quota errors are recognised (429 and 403 "Quota exceeded") and retried after a pause.

**IMAP import** (`imap.ts`). Optional fast path with a Gmail app password (stored encrypted only if the user ticks Remember; used then for initial/reconcile/full, never for incremental). Gmail's `X-GM-MSGID` (decimal) is the API message id in hex, so both paths fill the same rows. Strictly read-only: folders opened with `EXAMINE`, bodies with `BODY.PEEK`. Labels come from `X-GM-LABELS` (user labels matched by name; categories are not available over IMAP). Gmail's daily IMAP bandwidth limit (~2.5 GB) surfaces as `ImapLimitError`; a user-started import stops with that message, an automatic run falls back to the API.

**Auth/secrets.** OAuth uses only `gmail.readonly`. Refresh tokens and app passwords are AES-256-GCM encrypted with `NUXT_SECRET_KEY` (`server/services/crypto.ts`). When `NUXT_BASE_URL` is plain http on a non-localhost address, OAuth falls back to a paste-the-redirect-URL flow (`server/utils/mailstore.ts`). Optional Basic Auth via `server/middleware/basic-auth.ts`.

## Testing

`tests/fixtures/fake-provider.ts` is an in-memory Gmail (`FakeGmail`: add/trash/untrash/delete/label changes with a history log, `expireHistory()`, call counters) plus `rawMail()`; `tests/fixtures/setup.ts` gives an in-memory DB, temp blob store, account and runner deps. `tests/integration/imap.test.ts` has a `FakeImap` built on `FakeGmail`. Prefer extending these over mocking modules.

## Working in this repo

- Editing files under `server/` makes the running dev server reload, which interrupts any running sync or import (it resumes on the next run). During a long import, work in a git worktree instead.
- Drizzle's `db.$count()` returns a builder with better-sqlite3 here; use `select({ n: sql\`count(*)\` })`.
- Commits use the GitHub noreply address set in this repo's git config and carry no AI attribution trailer.
- `docs/site/` is the public homepage/privacy policy for the Google OAuth consent screen, deployed to GitHub Pages by `.github/workflows/pages.yml`.
