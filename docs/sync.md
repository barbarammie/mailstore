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

An **import** run (`server/sync/imap.ts`) downloads over IMAP with an app password first and then
runs a reconcile through the API. Gmail's IMAP message id (`X-GM-MSGID`, decimal) is the API id
in hexadecimal, so both paths fill the same records and the reconcile downloads nothing that IMAP
already delivered. Labels come from `X-GM-LABELS` (system labels like `\Inbox`, user labels by
name) and flags (`\Seen` absent → `UNREAD`, `\Flagged` → `STARRED`); messages from the Trash
folder get `TRASH`.

### Quota

New projects get 6,000 units per minute per user in Google's newer cost model, which works out
to about 100 `messages.get` calls per minute. All calls for an account share a `RateLimiter`
(`server/sync/limit.ts`) that counts documented units (5 per message): it starts at ~8 units/s,
lowers the rate by 25% and pauses 20 s on a quota error, and raises it by 10% per quiet 30 s.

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
