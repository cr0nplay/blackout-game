-- Private developer inbox; public clients can submit, never list messages.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('idea', 'bug')),
  nickname TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL CHECK(length(message) BETWEEN 10 AND 2000),
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'reviewed', 'resolved'))
);
CREATE INDEX IF NOT EXISTS feedback_status_date ON feedback(status, created_at DESC);
