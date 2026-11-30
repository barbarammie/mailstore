-- Full-text index over messages; rowid = messages.id.
-- Contentless (the text is not stored twice) with delete support; requires SQLite >= 3.43.
CREATE VIRTUAL TABLE `messages_fts` USING fts5(
  `subject`,
  `sender`,
  `recipients`,
  `body`,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `messages_fts_delete` AFTER DELETE ON `messages` BEGIN
  DELETE FROM `messages_fts` WHERE rowid = old.id;
END;
