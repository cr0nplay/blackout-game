CREATE TABLE feedback_push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE feedback_push_links (
  feedback_id TEXT NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES feedback_push_subscriptions(id) ON DELETE CASCADE,
  PRIMARY KEY(feedback_id, subscription_id)
);
CREATE INDEX feedback_push_subscription_links ON feedback_push_links(subscription_id);
