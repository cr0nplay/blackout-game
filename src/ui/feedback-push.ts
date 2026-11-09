import './feedback-push.css';

type Receipt = { id: string; token: string };
const PREFERENCE = 'blackout-feedback-push-enabled-v1';

/** Browser permission is requested exclusively from the explicit enable button. */
export class FeedbackPushControl {
  readonly element = document.createElement('section');
  private registration: ServiceWorkerRegistration | null = null;
  private publicKey: ArrayBuffer | null = null;
  private active = false;
  private busy = false;
  private disposed = false;
  private controller = new AbortController();
  private supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  private node = <T extends HTMLElement = HTMLElement>(id: string): T => this.element.querySelector<T>(id)!;
  private changed = () => { this.render(); if (this.active) void this.sync(); };
  private workerMessage = (event: MessageEvent) => {
    if (event.data?.type === 'feedback-open-history') window.dispatchEvent(new Event('feedback-open-history'));
  };

  constructor(private host: HTMLElement, private getReceipts: () => Receipt[]) {
    this.element.id = 'feedback-push';
    this.element.innerHTML = `<h3>Не пропусти відповідь</h3><p>Отримуй сповіщення про відповіді, навіть коли вкладка гри закрита. Текст звернення та відповіді залишиться у грі.</p><p class="feedback-push-apple">На iPhone / iPad: у Safari натисни «Поділитися» → «На початковий екран», а потім відкрий гру з іконки.</p><div id="feedback-push-status" role="status" aria-live="polite"></div><button id="feedback-push-enable" type="button" disabled>Увімкнути сповіщення</button><button id="feedback-push-disable" type="button" hidden>Вимкнути сповіщення</button>`;
    host.append(this.element);
    this.node<HTMLButtonElement>('#feedback-push-enable').onclick = () => void this.enable();
    this.node<HTMLButtonElement>('#feedback-push-disable').onclick = () => void this.disable();
    host.addEventListener('feedback-receipts-changed', this.changed);
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', this.workerMessage);
    const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    this.node('.feedback-push-apple').hidden = !apple;
    this.render();
    if (this.supported) void this.initialize();
  }

  private preference(): boolean { try { return localStorage.getItem(PREFERENCE) === 'true'; } catch { return false; } }
  private remember(value: boolean): void { try { localStorage.setItem(PREFERENCE, String(value)); } catch { /* Session access still works. */ } }
  private status(message: string, error = false): void {
    if (this.disposed) return;
    this.node('#feedback-push-status').textContent = message;
    this.node('#feedback-push-status').dataset.error = String(error);
  }

  private render(): void {
    if (this.disposed) return;
    const denied = this.supported && Notification.permission === 'denied';
    const enable = this.node<HTMLButtonElement>('#feedback-push-enable');
    const disable = this.node<HTMLButtonElement>('#feedback-push-disable');
    enable.hidden = this.active; disable.hidden = !this.active;
    enable.disabled = this.busy || !this.supported || !this.registration || !this.publicKey || !this.getReceipts().length || denied;
    disable.disabled = this.busy;
    this.element.setAttribute('aria-busy', String(this.busy));
    if (!this.supported) this.status('Цей браузер не підтримує push. Відповіді залишаться доступні у «Мої звернення».');
    else if (denied) this.status('Сповіщення заблоковані. Дозволь їх у налаштуваннях сайту в браузері, щоб увімкнути push.');
    else if (!this.getReceipts().length) this.status('Спочатку надішли ідею або повідомлення про помилку.');
  }

  private async request(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.controller.signal.addEventListener('abort', abort, { once: true });
    if (this.controller.signal.aborted) abort();
    const timeout = window.setTimeout(abort, 15_000);
    try {
      const response = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data !== 'object') throw new Error(typeof data?.error?.message === 'string' ? data.error.message : 'Не вдалося налаштувати сповіщення. Спробуй ще раз.');
      return data;
    } finally { clearTimeout(timeout); this.controller.signal.removeEventListener('abort', abort); }
  }

  private async initialize(): Promise<void> {
    try {
      const config = await this.request('/api/feedback/push/config');
      if (typeof config.publicKey !== 'string') { this.status('Push тимчасово недоступні. Відповідь можна перевірити у «Мої звернення».'); return; }
      const key = Uint8Array.from(atob(config.publicKey.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
      if (key.length !== 65 || key[0] !== 4) throw new Error('Не вдалося підготувати сповіщення.');
      this.publicKey = key.buffer;
      await navigator.serviceWorker.register('/feedback-sw.js', { scope: '/' });
      this.registration = await navigator.serviceWorker.ready;
      if (this.disposed) return;
      if (Notification.permission === 'granted' && this.preference()) {
        const subscription = await this.registration.pushManager.getSubscription();
        if (subscription && this.getReceipts().length) { await this.persist(subscription); this.active = true; this.status('Сповіщення увімкнено.'); }
      }
      this.render();
    } catch { this.status('Не вдалося підключити push. Перезавантаж сторінку, щоб повторити спробу.', true); this.render(); }
  }

  private async save(body: unknown): Promise<void> {
    const result = await this.request('/api/feedback/push', body);
    if (result.accepted !== true) throw new Error('Сервер не підтвердив налаштування сповіщень. Спробуй ще раз.');
  }

  private persist(subscription: PushSubscription): Promise<void> {
    return this.save({ receipts: this.getReceipts(), subscription: subscription.toJSON() });
  }

  private async enable(): Promise<void> {
    if (this.busy || !this.registration || !this.publicKey || !this.getReceipts().length) return;
    // Keep the permission prompt directly in the button's user activation.
    const permission = Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve(Notification.permission);
    this.busy = true; this.render(); this.status('Підключаємо сповіщення…');
    let subscription: PushSubscription | null = null;
    let created = false;
    try {
      if (await permission !== 'granted') { this.status('Сповіщення не дозволені. Їх можна ввімкнути у налаштуваннях браузера.'); return; }
      subscription = await this.registration.pushManager.getSubscription();
      if (!subscription) { subscription = await this.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.publicKey }); created = true; }
      await this.persist(subscription);
      if (this.disposed) return;
      this.active = true; this.remember(true); this.status('Сповіщення увімкнено.');
    } catch (error) {
      if (created && subscription) await subscription.unsubscribe().catch(() => false);
      this.status(error instanceof Error && !(error instanceof TypeError) ? error.message : 'Не вдалося підключити сповіщення. Перевір інтернет і спробуй ще раз.', true);
    } finally { this.busy = false; this.render(); }
  }

  private async sync(): Promise<void> {
    if (this.busy || !this.registration || !this.active || !this.getReceipts().length) return;
    this.busy = true; this.render();
    try {
      const subscription = await this.registration.pushManager.getSubscription();
      if (subscription) await this.persist(subscription);
    } catch { this.status('Не вдалося підключити сповіщення для нового звернення. Перезавантаж сторінку, щоб повторити.', true); }
    finally { this.busy = false; this.render(); }
  }

  private async disable(): Promise<void> {
    if (this.busy || !this.registration) return;
    this.busy = true; this.remember(false); this.render();
    try {
      const subscription = await this.registration.pushManager.getSubscription();
      if (subscription) {
        // Unsubscribing in the browser stops delivery even if the server is offline.
        const results = await Promise.allSettled([
          this.save({ receipts: this.getReceipts(), subscription: null, endpoint: subscription.endpoint }),
          subscription.unsubscribe().then(ok => { if (!ok) throw new Error('unsubscribe'); }),
        ]);
        if (results.every(result => result.status === 'rejected')) throw new Error('Не вдалося вимкнути сповіщення. Спробуй ще раз.');
      }
      this.active = false; this.status('Сповіщення вимкнено. Відповіді залишаться у «Мої звернення».');
    } catch (error) { this.status(error instanceof Error ? error.message : 'Не вдалося вимкнути сповіщення.', true); }
    finally { this.busy = false; this.render(); }
  }

  dispose(): void {
    this.disposed = true; this.controller.abort();
    this.host.removeEventListener('feedback-receipts-changed', this.changed);
    if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('message', this.workerMessage);
    this.element.remove();
  }
}
