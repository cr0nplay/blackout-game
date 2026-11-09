import './feedback.css';
import { normalizeNickname } from '../ranking/client';

interface FeedbackPanelOptions {
  onClose: () => void;
  getNickname: () => string;
  onOpenHistory?: () => void;
}
type FeedbackType = 'idea' | 'bug';
type FeedbackStatus = 'new' | 'reviewed' | 'resolved';
interface Receipt {
  id: string;
  token: string;
  kind: FeedbackType;
  nickname: string;
  message: string;
  createdAt: number;
  accepted: boolean;
}
interface FeedbackItem extends Omit<Receipt, 'token' | 'accepted'> {
  status: FeedbackStatus;
  reply: string | null;
  repliedAt: number | null;
}
const RECEIPTS_KEY = 'blackout-feedback-receipts-v1';
const READ_KEY = 'blackout-feedback-read-v1';
interface ReadReply { id: string; fingerprint: string; readAt: number }
const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const isToken = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const statusLabels: Record<FeedbackStatus, string> = { new: 'Нове', reviewed: 'На розгляді', resolved: 'Вирішено' };

/** Owns a feedback draft; the caller owns pausing and returning to the game. */
export class FeedbackPanel {
  readonly element: HTMLElement;
  private busy = false;
  private disposed = false;
  private nicknameEdited = false;
  private requestId: string | null = null;
  private receiptToken: string | null = null;
  private draftSignature = '';
  private controller: AbortController | null = null;
  private historyController: AbortController | null = null;
  private receipts: Receipt[] = [];
  private historyItems = new Map<string, FeedbackItem>();
  private historyVisible = false;
  private readReplies = new Map<string, ReadReply>();
  private notification: HTMLButtonElement;
  private pollTimer: number;
  private initialCheck: number;
  private notificationObserver: MutationObserver;
  private onFocus = () => { void this.checkReplies(); };
  private onVisibility = () => { if (document.hidden) this.historyController?.abort(); else void this.checkReplies(); };
  private onStorage = (event: StorageEvent) => {
    if (event.key === READ_KEY || event.key === null) { this.mergeReadReplies(); this.updateNotifications(); }
    if (event.key === RECEIPTS_KEY || event.key === null) void this.checkReplies();
  };
  private node = <T extends HTMLElement = HTMLElement>(selector: string): T => this.element.querySelector<T>(selector)!;

  constructor(host: HTMLElement, private options: FeedbackPanelOptions) {
    this.element = document.createElement('section');
    this.element.id = 'feedback-modal';
    this.element.className = 'modal feedback-modal';
    this.element.hidden = true;
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-labelledby', 'feedback-title');
    this.element.innerHTML = `<div class="feedback-heading"><div><div class="eyebrow">ПРЯМИЙ ЗВ’ЯЗОК ІЗ ДИСПЕТЧЕРСЬКОЮ</div><h2 id="feedback-title">Ідеї та помилки<span>.</span></h2></div><button type="button" id="feedback-close" class="feedback-close" aria-label="Закрити форму зворотного зв’язку">✕</button></div>
      <p class="feedback-intro">Придумав нову подію чи помітив баг? Напиши розробнику гри.</p>
      <div class="feedback-tabs" role="tablist" aria-label="Зворотний зв’язок"><button id="feedback-tab-new" type="button" role="tab" aria-selected="true" aria-controls="feedback-form">Написати</button><button id="feedback-tab-history" type="button" role="tab" aria-selected="false" aria-controls="feedback-history" tabindex="-1">Мої звернення</button></div>
      <p id="feedback-storage-warning" class="feedback-storage-warning" hidden>Браузер не дозволяє зберегти історію. Відповідь можна перевірити лише до закриття або перезавантаження цієї сторінки.</p>
      <form id="feedback-form" aria-labelledby="feedback-tab-new" novalidate>
        <fieldset class="feedback-kind"><legend>ЩО НАДСИЛАЄМО?</legend><div><label><input type="radio" name="feedback-type" value="idea" checked><span>✦ Ідею</span></label><label><input type="radio" name="feedback-type" value="bug"><span>⚒ Помилку</span></label></div></fieldset>
        <div class="feedback-field"><label for="feedback-message" id="feedback-message-label">ЩО ВАРТО ДОДАТИ?</label><textarea id="feedback-message" name="message" rows="5" minlength="10" maxlength="2000" placeholder="Опиши свою ідею: що зміниться і чому це буде цікаво." aria-describedby="feedback-message-note feedback-count" required></textarea><div class="feedback-field-note"><span id="feedback-message-note">Від 10 до 2000 символів.</span><span id="feedback-count">0 / 2000</span></div></div>
        <div class="feedback-field"><label for="feedback-nickname">ТВІЙ НІК <span>НЕОБОВ’ЯЗКОВО</span></label><input id="feedback-nickname" name="nickname" autocomplete="nickname" maxlength="40" placeholder="Можна залишити анонімно" aria-describedby="feedback-nickname-note"><small id="feedback-nickname-note">Якщо вказуєш нік — від 3 до 20 символів.</small></div>
        <div class="feedback-trap" aria-hidden="true"><label for="feedback-website">Website</label><input id="feedback-website" name="website" autocomplete="off" tabindex="-1"></div>
        <p class="feedback-privacy">Повідомлення та відповідь розробника приватні. Відповідь з’явиться у «Мої звернення» в цьому браузері. Не очищуй дані сайту, щоб зберегти доступ.</p>
        <div id="feedback-status" class="feedback-status" role="status" aria-live="polite"></div>
        <button id="feedback-submit" class="primary" type="submit">Надіслати <span>→</span></button>
      </form>
      <section id="feedback-history" role="tabpanel" aria-labelledby="feedback-tab-history" hidden><div class="feedback-history-toolbar"><p>Останні 50 звернень із цього браузера. Старі повідомлення, надіслані до появи відповідей, сюди не переносяться.</p><button id="feedback-refresh" type="button">↻ Оновити</button></div><p id="feedback-history-status" class="feedback-status" role="status" aria-live="polite"></p><div id="feedback-history-list"></div></section>`;
    host.append(this.element);
    this.node<HTMLButtonElement>('#feedback-close').onclick = () => this.options.onClose();
    this.node<HTMLButtonElement>('#feedback-tab-new').onclick = () => this.selectTab(false);
    this.node<HTMLButtonElement>('#feedback-tab-history').onclick = () => this.selectTab(true);
    this.node('.feedback-tabs').onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const history = event.key === 'End' || (event.key !== 'Home' && !this.historyVisible);
      this.selectTab(history); this.node<HTMLButtonElement>(history ? '#feedback-tab-history' : '#feedback-tab-new').focus();
    };
    this.node<HTMLButtonElement>('#feedback-refresh').onclick = () => { void this.refreshHistory(); };
    this.node<HTMLFormElement>('#feedback-form').onsubmit = event => { event.preventDefault(); void this.submit(); };
    this.node<HTMLTextAreaElement>('#feedback-message').oninput = () => this.changed();
    this.node<HTMLInputElement>('#feedback-nickname').oninput = () => { this.nicknameEdited = true; this.changed(); };
    for (const radio of this.element.querySelectorAll<HTMLInputElement>('[name="feedback-type"]')) radio.onchange = () => { this.updateType(); this.changed(); };
    this.updateType();
    this.readReceipts();
    this.mergeReadReplies();
    this.notification = document.createElement('button');
    this.notification.id = 'feedback-notification'; this.notification.type = 'button';
    this.notification.hidden = true; this.notification.setAttribute('aria-live', 'polite');
    this.notification.onclick = () => this.options.onOpenHistory?.();
    document.body.append(this.notification);
    const positionNotification = () => {
      const target = document.querySelector<HTMLElement>('#modal-layer:not([hidden]) > section:not([hidden])') ?? document.body;
      if (this.notification.parentElement !== target) target.append(this.notification);
    };
    this.notificationObserver = new MutationObserver(positionNotification);
    this.notificationObserver.observe(host, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    positionNotification();
    window.addEventListener('focus', this.onFocus);
    window.addEventListener('storage', this.onStorage);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.pollTimer = window.setInterval(() => { void this.checkReplies(); }, 60_000);
    this.initialCheck = window.setTimeout(() => { void this.checkReplies(); }, 0);
  }

  show(): void {
    if (this.disposed) return;
    this.element.hidden = false;
    if (!this.nicknameEdited) this.node<HTMLInputElement>('#feedback-nickname').value = this.options.getNickname();
    this.updateCount();
    if (this.historyVisible) void this.refreshHistory();
  }

  hide(): void { this.element.hidden = true; this.historyController?.abort(); }

  showHistory(): void {
    const alreadySelected = this.historyVisible;
    this.show();
    if (!alreadySelected) this.selectTab(true);
  }

  getReceipts(): { id: string; token: string }[] {
    this.mergeReceipts();
    return this.receipts.filter(receipt => receipt.accepted).map(({ id, token }) => ({ id, token }));
  }

  /** Checks in the background without stealing focus, pausing play or showing network errors. */
  private async checkReplies(): Promise<void> {
    if (this.disposed || document.hidden || this.historyController) return;
    this.mergeReceipts();
    if (this.receipts.length) await this.refreshHistory(true);
  }

  private fingerprint(item: FeedbackItem): string { return JSON.stringify([item.repliedAt, item.reply]); }

  private isUnread(item: FeedbackItem): boolean {
    if (!item.reply) return false;
    const seen = this.readReplies.get(item.id);
    if (!seen) return true;
    if (seen.fingerprint === this.fingerprint(item)) return false;
    try {
      const timestamp = JSON.parse(seen.fingerprint)?.[0];
      // A different tab may have already read a newer version than this tab cached.
      if (typeof timestamp === 'number' && typeof item.repliedAt === 'number' && timestamp > item.repliedAt) return false;
    } catch { /* A malformed marker must not suppress a new reply. */ }
    return true;
  }

  private mergeReadReplies(): void {
    try {
      const rows: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? '[]');
      if (!Array.isArray(rows)) return;
      for (const value of rows.slice(-50)) {
        if (!value || typeof value !== 'object') continue;
        const row = value as Partial<ReadReply>;
        if (!isId(row.id) || typeof row.fingerprint !== 'string' || row.fingerprint.length > 16_100 || typeof row.readAt !== 'number' || !Number.isFinite(row.readAt)) continue;
        if ((this.readReplies.get(row.id)?.readAt ?? -1) <= row.readAt) this.readReplies.set(row.id, row as ReadReply);
      }
    } catch { /* Read markers still work for this open page when storage is unavailable. */ }
  }

  private markRepliesRead(): void {
    if (this.element.hidden || !this.historyVisible || document.hidden) return;
    this.mergeReadReplies();
    for (const item of this.historyItems.values()) if (item.reply) {
      const previous = this.readReplies.get(item.id);
      if (this.isUnread(item)) this.readReplies.set(item.id, { id: item.id, fingerprint: this.fingerprint(item), readAt: Math.max(Date.now(), (previous?.readAt ?? 0) + 1) });
    }
    const known = new Set(this.receipts.map(item => item.id));
    this.readReplies = new Map([...this.readReplies].filter(([id]) => known.has(id)).slice(-50));
    try { localStorage.setItem(READ_KEY, JSON.stringify([...this.readReplies.values()])); }
    catch { this.setStorageUnavailable(); }
  }

  private updateNotifications(): void {
    this.mergeReadReplies();
    const unread = [...this.historyItems.values()].filter(item => this.isUnread(item)).length;
    this.notification.hidden = unread === 0;
    this.notification.textContent = unread === 1 ? '✉ Є відповідь розробника · Відкрити →' : `✉ Нових відповідей: ${unread} · Відкрити →`;
    for (const id of ['menu-feedback', 'header-feedback', 'pause-feedback', 'over-feedback']) {
      const button = document.getElementById(id);
      if (!button) continue;
      if (unread) { button.dataset.feedbackUnread = String(unread); button.setAttribute('aria-description', `Непрочитаних відповідей: ${unread}`); }
      else { delete button.dataset.feedbackUnread; button.removeAttribute('aria-description'); }
    }
  }

  private readReceipts(): void {
    let raw: string | null;
    try { raw = localStorage.getItem(RECEIPTS_KEY); }
    catch { this.setStorageUnavailable(); return; }
    try {
      const saved: unknown = JSON.parse(raw ?? '[]');
      if (!Array.isArray(saved)) return;
      const unique = new Set<string>();
      this.receipts = saved.filter((entry): entry is Receipt => {
        if (!entry || typeof entry !== 'object') return false;
        const row = entry as Partial<Receipt>;
        if (!isId(row.id) || !isToken(row.token) || unique.has(row.id) || !['idea', 'bug'].includes(row.kind ?? '') || typeof row.nickname !== 'string' || row.nickname.length > 80 || typeof row.message !== 'string' || row.message.length > 8000 || typeof row.createdAt !== 'number' || !Number.isFinite(new Date(row.createdAt).getTime()) || typeof row.accepted !== 'boolean') return false;
        unique.add(row.id); return true;
      }).slice(-50);
    } catch { /* A damaged local record must not prevent sending a new report. */ }
  }

  private saveReceipts(): void {
    this.mergeReceipts();
    try { localStorage.setItem(RECEIPTS_KEY, JSON.stringify(this.receipts)); }
    catch { this.setStorageUnavailable(); }
  }

  private mergeReceipts(): void {
    const current = this.receipts;
    this.readReceipts();
    const merged = new Map(this.receipts.map(receipt => [receipt.id, receipt]));
    for (const receipt of current) {
      const stored = merged.get(receipt.id);
      merged.set(receipt.id, { ...receipt, accepted: receipt.accepted || stored?.accepted === true });
    }
    // Another open tab may have submitted a report since this panel was created.
    this.receipts = [...merged.values()].sort((left, right) => left.createdAt - right.createdAt).slice(-50);
    const known = new Set(this.receipts.map(receipt => receipt.id));
    for (const id of this.historyItems.keys()) if (!known.has(id)) this.historyItems.delete(id);
    for (const id of this.readReplies.keys()) if (!known.has(id)) this.readReplies.delete(id);
  }

  private setStorageUnavailable(): void {
    this.node('#feedback-storage-warning').hidden = false;
  }

  private selectTab(history: boolean): void {
    this.historyVisible = history;
    this.node('#feedback-form').hidden = history;
    this.node('#feedback-history').hidden = !history;
    this.node('#feedback-tab-new').setAttribute('aria-selected', String(!history));
    this.node('#feedback-tab-history').setAttribute('aria-selected', String(history));
    this.node('#feedback-tab-new').tabIndex = history ? -1 : 0;
    this.node('#feedback-tab-history').tabIndex = history ? 0 : -1;
    if (history) { this.renderHistory(); void this.refreshHistory(); }
    else this.historyController?.abort();
  }

  private renderHistory(): void {
    const list = this.node('#feedback-history-list'); list.replaceChildren();
    if (!this.receipts.length) {
      const empty = document.createElement('p'); empty.className = 'feedback-history-empty';
      empty.textContent = 'Тут з’являться твої нові ідеї, баг-репорти та відповіді розробника.'; list.append(empty); return;
    }
    for (const receipt of [...this.receipts].reverse()) {
      const item = this.historyItems.get(receipt.id);
      const card = document.createElement('article'); card.className = 'feedback-history-card';
      const heading = document.createElement('div'); heading.className = 'feedback-history-heading';
      const kind = document.createElement('strong'); kind.textContent = receipt.kind === 'bug' ? 'Помилка' : 'Ідея';
      const state = document.createElement('span'); state.className = 'feedback-history-state'; state.dataset.state = item?.status ?? (receipt.accepted ? 'new' : 'pending');
      state.textContent = item ? statusLabels[item.status] : receipt.accepted ? statusLabels.new : 'Доставку не підтверджено';
      heading.append(kind, state); card.append(heading);
      const date = document.createElement('time'); date.dateTime = new Date(receipt.createdAt).toISOString();
      date.textContent = new Date(receipt.createdAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv' }); card.append(date);
      const message = document.createElement('p'); message.className = 'feedback-history-message'; message.textContent = item?.message ?? receipt.message; card.append(message);
      if (item?.reply) {
        const reply = document.createElement('div'); reply.className = 'feedback-developer-reply';
        const label = document.createElement('strong'); label.textContent = 'Відповідь розробника';
        const text = document.createElement('p'); text.textContent = item.reply; reply.append(label, text); card.append(reply);
        if (typeof item.repliedAt === 'number' && Number.isFinite(new Date(item.repliedAt).getTime())) {
          const date = document.createElement('time'); date.dateTime = new Date(item.repliedAt).toISOString();
          date.textContent = new Date(item.repliedAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv' }); reply.append(date);
        }
      } else {
        const note = document.createElement('p'); note.className = 'feedback-reply-pending';
        note.textContent = receipt.accepted || item ? 'Розробник ще не залишив відповідь.' : 'Сервер ще не підтвердив отримання. Якщо надсилання завершилося помилкою, повтори його у формі.'; card.append(note);
        if (!receipt.accepted && !item) {
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'feedback-history-retry'; retry.textContent = 'Відкрити для повторного надсилання'; retry.disabled = this.busy;
          retry.onclick = () => {
            if (this.busy) return;
            this.node<HTMLTextAreaElement>('#feedback-message').value = receipt.message;
            this.node<HTMLInputElement>('#feedback-nickname').value = receipt.nickname;
            this.nicknameEdited = true;
            for (const radio of this.element.querySelectorAll<HTMLInputElement>('[name="feedback-type"]')) radio.checked = radio.value === receipt.kind;
            this.node<HTMLInputElement>('#feedback-website').value = '';
            this.requestId = receipt.id; this.receiptToken = receipt.token;
            this.draftSignature = JSON.stringify({ type: receipt.kind, message: receipt.message, nickname: receipt.nickname, website: '' });
            this.updateType(); this.updateCount(); this.selectTab(false); this.status('Чернетку відновлено. Можна повторити надсилання.');
          };
          card.append(retry);
        }
      }
      list.append(card);
    }
  }

  private async refreshHistory(silent = false): Promise<void> {
    this.historyController?.abort();
    this.mergeReceipts(); this.renderHistory();
    if (this.disposed || !this.receipts.length) { this.renderHistory(); this.node('#feedback-history-status').textContent = ''; return; }
    const controller = new AbortController(); this.historyController = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    const button = this.node<HTMLButtonElement>('#feedback-refresh'); button.disabled = true;
    const status = this.node('#feedback-history-status');
    if (!silent) { status.textContent = 'Перевіряємо відповіді…'; status.dataset.error = 'false'; }
    const known = new Set(this.receipts.map(receipt => receipt.id));
    try {
      const response = await fetch('/api/feedback/status', {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ receipts: this.receipts.map(({ id, token }) => ({ id, token })) }),
        signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
      });
      const result = await response.json().catch(() => null) as { items?: unknown; error?: { message?: unknown } } | null;
      if (!response.ok || !Array.isArray(result?.items)) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'Не вдалося перевірити відповіді. Спробуй оновити ще раз.');
      if (this.disposed || controller.signal.aborted) return;
      let newlyAccepted = false;
      for (const value of result.items) {
        if (!value || typeof value !== 'object') continue;
        const item = value as Partial<FeedbackItem>;
        if (!isId(item.id) || !known.has(item.id) || !['new', 'reviewed', 'resolved'].includes(item.status ?? '') || typeof item.message !== 'string' || item.message.length > 8000 || (item.reply !== null && (typeof item.reply !== 'string' || item.reply.length > 8000))) continue;
        this.historyItems.set(item.id, item as FeedbackItem);
        const receipt = this.receipts.find(entry => entry.id === item.id); if (receipt) { newlyAccepted ||= !receipt.accepted; receipt.accepted = true; }
      }
      this.saveReceipts(); this.renderHistory(); this.markRepliesRead(); this.updateNotifications();
      if (newlyAccepted) this.element.dispatchEvent(new CustomEvent('feedback-receipts-changed'));
      if (!silent) status.textContent = 'Відповіді оновлено.';
    } catch (error) {
      if (this.disposed || this.historyController !== controller || silent) return;
      status.textContent = controller.signal.aborted ? 'Сервер не встиг відповісти. Спробуй оновити ще раз.' : error instanceof Error && !(error instanceof TypeError) ? error.message : 'Не вдалося з’єднатися із сервером. Попередні відповіді залишилися на екрані.';
      status.dataset.error = 'true';
    } finally {
      clearTimeout(timeout);
      if (this.historyController === controller) { this.historyController = null; if (!this.disposed) button.disabled = false; }
    }
  }

  private get type(): FeedbackType {
    return this.element.querySelector<HTMLInputElement>('[name="feedback-type"]:checked')?.value === 'bug' ? 'bug' : 'idea';
  }

  private updateType(): void {
    const bug = this.type === 'bug';
    this.node('#feedback-message-label').textContent = bug ? 'ЩО ПІШЛО НЕ ТАК?' : 'ЩО ВАРТО ДОДАТИ?';
    this.node<HTMLTextAreaElement>('#feedback-message').placeholder = bug
      ? 'Що сталося? Як це повторити? Що мало відбутися? За можливості вкажи пристрій і браузер.'
      : 'Опиши свою ідею: що зміниться і чому це буде цікаво.';
  }

  private changed(): void {
    this.updateCount();
    for (const field of this.element.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
    if (!this.busy) this.status('');
  }

  private updateCount(): void {
    const length = Array.from(this.node<HTMLTextAreaElement>('#feedback-message').value).length;
    this.node('#feedback-count').textContent = `${length} / 2000`;
  }

  private status(message: string, error = false): void {
    this.node('#feedback-status').textContent = message;
    this.node('#feedback-status').dataset.error = String(error);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    for (const field of this.element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('#feedback-form input, #feedback-form textarea, #feedback-submit')) field.disabled = busy;
    this.node<HTMLButtonElement>('#feedback-submit').firstChild!.textContent = busy ? 'Надсилаємо… ' : 'Надіслати ';
    this.node('#feedback-form').setAttribute('aria-busy', String(busy));
    if (this.historyVisible) this.renderHistory();
  }

  private invalid(selector: string, message: string): void {
    const field = this.node<HTMLInputElement | HTMLTextAreaElement>(selector);
    field.setAttribute('aria-invalid', 'true');
    this.status(message, true);
    field.focus();
  }

  private async submit(): Promise<void> {
    if (this.busy || this.disposed) return;
    const message = this.node<HTMLTextAreaElement>('#feedback-message').value.trim();
    const length = Array.from(message).length;
    if (length < 10 || length > 2000) { this.invalid('#feedback-message', 'Опиши повідомлення від 10 до 2000 символів.'); return; }
    let nickname = this.node<HTMLInputElement>('#feedback-nickname').value.trim();
    if (nickname) {
      try { nickname = normalizeNickname(nickname); }
      catch (error) { this.invalid('#feedback-nickname', error instanceof Error ? error.message : 'Перевір нік: від 3 до 20 символів.'); return; }
    }
    const draft = { type: this.type, message, nickname, website: this.node<HTMLInputElement>('#feedback-website').value };
    const signature = JSON.stringify(draft);
    // Retry the same draft with the same identifier if its response was lost.
    if (!this.requestId || signature !== this.draftSignature) {
      this.requestId = crypto.randomUUID(); this.draftSignature = signature;
      this.receiptToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      this.receipts.push({ id: this.requestId, token: this.receiptToken, kind: draft.type, nickname, message, createdAt: Date.now(), accepted: false });
      this.receipts = this.receipts.slice(-50); this.saveReceipts();
    }
    const requestId = this.requestId;
    const controller = new AbortController(); this.controller = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    this.setBusy(true); this.status('Надсилаємо повідомлення…');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, receiptToken: this.receiptToken, ...draft }), signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
      });
      const result = await response.json().catch(() => null) as { accepted?: unknown; id?: unknown; error?: { message?: unknown } } | null;
      if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'Не вдалося надіслати повідомлення. Спробуй ще раз.');
      if (result?.accepted !== true || result.id !== requestId) throw new Error('Сервер не підтвердив отримання. Спробуй надіслати ще раз.');
      if (this.disposed) return;
      const receipt = this.receipts.find(entry => entry.id === requestId); if (receipt) receipt.accepted = true;
      this.saveReceipts();
      this.element.dispatchEvent(new CustomEvent('feedback-receipts-changed'));
      this.node<HTMLTextAreaElement>('#feedback-message').value = '';
      this.node<HTMLInputElement>('#feedback-website').value = '';
      this.requestId = null; this.receiptToken = null; this.draftSignature = ''; this.updateCount();
      this.status('Дякуємо! Повідомлення отримано розробником.');
    } catch (error) {
      if (this.disposed) return;
      this.status(controller.signal.aborted
        ? 'Сервер не встиг відповісти. Текст залишився у формі — спробуй надіслати ще раз.'
        : error instanceof TypeError ? 'Не вдалося з’єднатися із сервером. Текст збережений у формі — перевір інтернет і спробуй ще раз.'
          : error instanceof Error ? error.message : 'Не вдалося надіслати повідомлення. Текст залишився у формі.', true);
    } finally {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
      if (!this.disposed) this.setBusy(false);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.controller?.abort(); this.controller = null;
    this.historyController?.abort(); this.historyController = null;
    clearInterval(this.pollTimer); clearTimeout(this.initialCheck);
    window.removeEventListener('focus', this.onFocus); window.removeEventListener('storage', this.onStorage);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.notificationObserver.disconnect();
    this.notification.remove();
    this.element.remove();
  }
}
