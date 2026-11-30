# Sync and trash rules

## Data model

Each archived message has two status fields:

- `gmail_status`: what Gmail says, `present`, `trash` (in Gmail's trash) or `gone` (no longer in Gmail).
- `state`: what Mailstore shows, `active` (archive) or `trashed` (local Trash).

`state` is derived: `trashed` when `gmail_status` is `trash` or `gone`, unless the message was
restored locally (`restored_at` set), which pins it to `active`. `gone` is final because Gmail
never reuses message ids. Nothing in the sync engine deletes rows or blobs; only an explicit
purge does (`server/services/trash.ts`).

## Sync kinds (`server/sync/engine.ts`, `server/sync/runner.ts`)

| Kind | When | What |
|---|---|---|
| initial | account has no history cursor | list all ids, download what is missing, set cursor |
| incremental | normal background sync | `history.list` since the cursor: added, deleted, label changes |
| reconcile | weekly, or when Gmail's history expired (404) | compare complete id lists with the archive, download missing |
| full | "Full sync" button | reconcile, optionally re-read the labels of every message |

The cursor (`accounts.history_id`) is taken from Gmail *before* listing, so changes made during
a long sync are replayed by the next incremental sync. An initial sync that is interrupted
resumes where it stopped: messages that are already archived are never downloaded again.

### Incremental events

| History event | Archived message | Unknown message |
|---|---|---|
| messageAdded | update labels/status | download (unless spam/draft) |
| labelAdded TRASH | trashed (`trash`) | download |
| labelRemoved TRASH | active again | download |
| messageDeleted | trashed (`gone`) | ignore (it is already gone) |

### Reconcile

Four id-only listings (all, TRASH, SPAM, DRAFT; with `includeSpamTrash`):

- archived, not `gone`, missing from *all* → `gone`
- in TRASH → `trash`, otherwise → `present`
- in *all*, not archived, not spam/draft → download

As a guard, a reconcile aborts when Gmail returns no ids at all while the archive has messages.

## Storage

- `<data>/mailstore.db`: SQLite in WAL mode, FTS5 index `messages_fts` (contentless).
- `<data>/blobs/ab/cd/<sha256>.eml.zst`: exact bytes from Gmail (`format=raw`), zstd level 6.
