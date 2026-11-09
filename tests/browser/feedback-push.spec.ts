import { expect, test, type Page } from '@playwright/test';

const receipt = { id: 'a2d5f873-bc01-4a7e-9b22-c862009ba4fe', token: 'b'.repeat(64), kind: 'idea', nickname: '', message: 'Додайте щоденний режим гри.', createdAt: Date.UTC(2026, 10, 9), accepted: true };
const publicKey = 'B' + 'A'.repeat(86);

async function browserPush(page: Page, options: { receipts?: boolean; permission?: 'default' | 'granted' | 'denied'; answer?: 'granted' | 'denied' } = {}): Promise<void> {
  await page.addInitScript(({ report, settings }) => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
    if (settings.receipts !== false) localStorage.setItem('blackout-feedback-receipts-v1', JSON.stringify([report]));
    let permission: NotificationPermission = settings.permission ?? 'default';
    const stats = { permissionRequests: 0, subscriptions: 0, unsubscribed: 0 };
    Object.defineProperty(window, '__PUSH_TEST__', { value: stats });
    class MockNotification {
      static get permission() { return permission; }
      static requestPermission(): Promise<NotificationPermission> { stats.permissionRequests++; permission = settings.answer ?? 'granted'; return Promise.resolve(permission); }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification });
    const subscriptionData = { endpoint: 'https://fcm.googleapis.com/fcm/send/browser-test-endpoint', expirationTime: null, keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) } };
    let activeSubscription: typeof subscription | null = null;
    const subscription = { ...subscriptionData, toJSON: () => subscriptionData, unsubscribe: async () => { stats.unsubscribed++; activeSubscription = null; return true; } };
    const registration = { scope: `${location.origin}/`, active: { state: 'activated', postMessage() {} }, update: async () => undefined,
      pushManager: { getSubscription: async () => activeSubscription, subscribe: async () => { stats.subscriptions++; activeSubscription = subscription; return subscription; } } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      register: async () => registration, ready: Promise.resolve(registration), controller: registration.active,
      addEventListener() {}, removeEventListener() {},
    } });
  }, { report: receipt, settings: options });
  await page.route('**/api/feedback/push/config', route => route.fulfill({ status: 200, json: { publicKey } }));
  await page.route('**/api/feedback/status', route => route.fulfill({ status: 200, json: { items: [] } }));
}

async function openWidget(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#menu-feedback').click();
  await expect(page.locator('#feedback-push')).toBeVisible();
}

const stats = (page: Page) => page.evaluate(() => (window as unknown as { __PUSH_TEST__: { permissionRequests: number; subscriptions: number; unsubscribed: number } }).__PUSH_TEST__);

test('push permission is requested only after the player explicitly enables notifications', async ({ page }) => {
  await browserPush(page);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/feedback/push', async route => {
    requests.push(route.request().postDataJSON()); await route.fulfill({ status: 200, json: { accepted: true } });
  });
  await openWidget(page);
  await expect(page.locator('#feedback-push-enable')).toBeEnabled();
  expect((await stats(page)).permissionRequests).toBe(0);
  expect(requests).toEqual([]);
  await page.locator('#feedback-push-enable').click();
  await expect(page.locator('#feedback-push-disable')).toBeVisible();
  expect((await stats(page)).permissionRequests).toBe(1);
  expect((await stats(page)).subscriptions).toBe(1);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ receipts: [{ id: receipt.id, token: receipt.token }], subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/browser-test-endpoint' } });
  await page.locator('#feedback-push-disable').click();
  await expect(page.locator('#feedback-push-enable')).toBeVisible();
  expect((await stats(page)).unsubscribed).toBe(1);
  expect(requests[1]).toMatchObject({ subscription: null, endpoint: 'https://fcm.googleapis.com/fcm/send/browser-test-endpoint' });
});

test('push cannot be enabled without a saved report and does not prompt on first visit', async ({ page }) => {
  await browserPush(page, { receipts: false });
  await openWidget(page);
  await expect(page.locator('#feedback-push-enable')).toBeDisabled();
  expect((await stats(page)).permissionRequests).toBe(0);
  expect((await stats(page)).subscriptions).toBe(0);
});

test('denying browser permission leaves push disabled and explains how to change it', async ({ page }) => {
  await browserPush(page, { answer: 'denied' });
  let posts = 0;
  await page.route('**/api/feedback/push', route => { posts++; return route.fulfill({ status: 200, json: { accepted: true } }); });
  await openWidget(page);
  await page.locator('#feedback-push-enable').click();
  await expect(page.locator('#feedback-push-status')).toContainText(/дозв|налаштуван|заблок/i);
  await expect(page.locator('#feedback-push-disable')).toBeHidden();
  expect((await stats(page)).permissionRequests).toBe(1);
  expect((await stats(page)).subscriptions).toBe(0);
  expect(posts).toBe(0);
});

test('a failed server subscription is not shown as enabled and can be retried', async ({ page }) => {
  await browserPush(page);
  let posts = 0;
  await page.route('**/api/feedback/push', route => {
    posts++;
    return posts === 1 ? route.fulfill({ status: 503, json: { error: { message: 'Не вдалося зберегти підписку. Спробуй ще раз.' } } })
      : route.fulfill({ status: 200, json: { accepted: true } });
  });
  await openWidget(page);
  await page.locator('#feedback-push-enable').click();
  await expect(page.locator('#feedback-push-status')).toContainText(/Не вдалося/);
  await expect(page.locator('#feedback-push-disable')).toBeHidden();
  await expect(page.locator('#feedback-push-enable')).toBeEnabled();
  await page.locator('#feedback-push-enable').click();
  await expect(page.locator('#feedback-push-disable')).toBeVisible();
  expect(posts).toBe(2);
});

test('a successful HTTP response must confirm the subscription before push is shown as enabled', async ({ page }) => {
  await browserPush(page);
  await page.route('**/api/feedback/push', route => route.fulfill({ status: 200, json: { accepted: false } }));
  await openWidget(page);
  await page.locator('#feedback-push-enable').click();
  await expect(page.locator('#feedback-push-status')).toContainText(/підтверд|Не вдалося/);
  await expect(page.locator('#feedback-push-disable')).toBeHidden();
  await expect(page.locator('#feedback-push-enable')).toBeEnabled();
  expect((await stats(page)).unsubscribed).toBe(1);
});

test('the notification worker shows a private generic notice and safely opens or focuses the reply inbox', async ({ page }) => {
  const response = await page.request.get('/feedback-sw.js');
  expect(response.ok()).toBe(true);
  const source = await response.text();
  await browserPush(page, { receipts: false });
  await page.goto('/');
  const result = await page.evaluate(async code => {
    const listeners = new Map<string, (event: any) => void>();
    const notices: { title: string; options: { body: string; data: { url: string } } }[] = [];
    const focused: string[] = [], opened: string[] = [], messages: unknown[] = [];
    let closed = 0;
    let windows: { url: string; focus: () => Promise<void>; postMessage: (value: unknown) => void }[] = [];
    const fakeWorker = {
      location: { origin: location.origin },
      addEventListener: (name: string, callback: (event: any) => void) => listeners.set(name, callback),
      skipWaiting: async () => undefined,
      registration: { showNotification: async (title: string, options: { body: string; data: { url: string } }) => { notices.push({ title, options }); } },
      clients: {
        claim: async () => undefined,
        matchAll: async () => windows,
        openWindow: async (url: string) => { opened.push(url); },
      },
    };
    new Function('self', code)(fakeWorker);
    const emit = async (type: string, fields: Record<string, unknown>) => {
      let completion: Promise<unknown> | undefined;
      listeners.get(type)!({ ...fields, waitUntil: (promise: Promise<unknown>) => { completion = promise; } });
      await completion;
    };
    await emit('push', { data: { json: () => ({ title: 'Приватний текст', body: 'Секретне звернення', url: 'https://other.invalid/' }) } });
    await emit('push', { data: null });
    windows = [
      { url: `${location.origin}/admin-feedback`, focus: async () => { focused.push('admin'); }, postMessage: value => messages.push(value) },
      { url: 'https://other.invalid/', focus: async () => { focused.push('external'); }, postMessage: value => messages.push(value) },
      { url: `${location.origin}/?existing=game`, focus: async () => { focused.push('game'); }, postMessage: value => messages.push(value) },
    ];
    const notification = { close: () => { closed++; }, data: { url: 'https://other.invalid/' } };
    await emit('notificationclick', { notification });
    windows = [];
    await emit('notificationclick', { notification });
    return { notices, focused, opened, messages, closed, handlesFetch: listeners.has('fetch') };
  }, source);
  expect(result.notices).toHaveLength(2);
  for (const notice of result.notices) {
    expect(notice.title).toBe('Відповідь розробника');
    expect(notice.options.body).toBe('Є відповідь на твоє звернення у «Графік блекауту».');
    expect(notice.options.data.url).toBe('/?feedback=replies');
  }
  expect(JSON.stringify(result.notices)).not.toMatch(/Приватний текст|Секретне звернення|other\.invalid/);
  expect(result.focused).toEqual(['game']);
  expect(result.messages).toEqual([{ type: 'feedback-open-history' }]);
  expect(result.opened).toEqual(['/?feedback=replies']);
  expect(result.closed).toBe(2);
  expect(result.handlesFetch).toBe(false);
});
