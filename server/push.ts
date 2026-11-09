import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push';
import type { D1Database, RankingEnv } from './api';

const base64url = /^[A-Za-z0-9_-]+={0,2}$/;
function bytes(value: unknown, size: number): value is string {
  if (typeof value !== 'string' || !base64url.test(value) || value.length > 128) return false;
  try { return atob(value.replace(/-/g, '+').replace(/_/g, '/')).length === size; } catch { return false; }
}
export function pushPublicKey(env: RankingEnv): string | null {
  try {
    const subject = new URL(env.FEEDBACK_VAPID_SUBJECT ?? '');
    return bytes(env.FEEDBACK_VAPID_PUBLIC_KEY, 65) && atob(env.FEEDBACK_VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/')).charCodeAt(0) === 4
      && bytes(env.FEEDBACK_VAPID_PRIVATE_KEY, 32) && ['https:', 'mailto:'].includes(subject.protocol) ? env.FEEDBACK_VAPID_PUBLIC_KEY : null;
  } catch { return null; }
}
/** Only browser-owned push services are allowed: never fetch arbitrary submitted URLs. */
export function validPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value), host = url.hostname;
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && (!url.port || url.port === '443')
      && (host === 'fcm.googleapis.com' || host === 'web.push.apple.com' || host === 'push.services.mozilla.com' || host.endsWith('.push.services.mozilla.com') || host.endsWith('.notify.windows.com'));
  } catch { return false; }
}
export function parsePushSubscription(value: unknown): PushSubscription | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!validPushEndpoint(row.endpoint) || !bytes(row.keys?.p256dh, 65) || !bytes(row.keys?.auth, 16)) return null;
  try { if (atob(row.keys.p256dh.replace(/-/g, '+').replace(/_/g, '/')).charCodeAt(0) !== 4) return null; } catch { return null; }
  return { endpoint: row.endpoint, expirationTime: null, keys: { p256dh: row.keys.p256dh, auth: row.keys.auth } };
}
export async function validSubscriptionPoint(subscription: PushSubscription): Promise<boolean> {
  try {
    const raw = Uint8Array.from(atob(subscription.keys.p256dh.replace(/-/g, '+').replace(/_/g, '/')), value => value.charCodeAt(0));
    await crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch { return false; }
}
export async function endpointId(endpoint: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))), byte => byte.toString(16).padStart(2, '0')).join('');
}
/** A delivery failure must never discard a successfully saved developer reply. */
export async function sendFeedbackPush(db: D1Database, env: RankingEnv, feedbackId: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (!pushPublicKey(env)) return;
  try {
    const rows = await db.prepare('SELECT s.* FROM feedback_push_subscriptions s JOIN feedback_push_links l ON l.subscription_id=s.id WHERE l.feedback_id=? LIMIT 10').bind(feedbackId).all<{ id: string; endpoint: string; p256dh: string; auth: string }>();
    await Promise.allSettled((rows.results ?? []).map(async row => {
      if (!validPushEndpoint(row.endpoint)) return;
      const subscription = parsePushSubscription({ endpoint: row.endpoint, keys: row });
      if (!subscription) return;
      const payload = await buildPushPayload({ data: JSON.stringify({ title: 'Відповідь розробника', body: 'Є відповідь на твоє звернення у «Графік блекауту».', url: '/?feedback=replies', tag: `feedback-reply:${feedbackId}` }), options: { ttl: 86400 } }, subscription,
        { publicKey: env.FEEDBACK_VAPID_PUBLIC_KEY!, privateKey: env.FEEDBACK_VAPID_PRIVATE_KEY!, subject: env.FEEDBACK_VAPID_SUBJECT! });
      const response = await fetcher(row.endpoint, { ...payload, redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (response.status === 404 || response.status === 410) await db.prepare('DELETE FROM feedback_push_subscriptions WHERE id=?').bind(row.id).run();
    }));
  } catch { /* Push is best effort; the private inbox remains the source of truth. */ }
}
