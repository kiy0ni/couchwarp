-- Errors the site and the app ran into, grouped: the same error seen again only counts.
-- No account, no address: what broke, in which version, on which system.
CREATE TABLE error_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- SHA-256 of the source, the message and the first line of the stack.
  fingerprint TEXT NOT NULL UNIQUE,
  -- "web" (a page), "app" (the desktop app's own code) or "host" (a hosting session).
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT NOT NULL,
  -- The page, without its query or fragment (a console key lives in the fragment).
  page TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  count INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE INDEX error_reports_by_last ON error_reports(last_at);
