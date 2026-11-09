import './feedback.css';
import { normalizeNickname } from '../ranking/client';

interface FeedbackPanelOptions {
  onClose: () => void;
  getNickname: () => string;
}
type FeedbackType = 'idea' | 'bug';

/** Owns a feedback draft; the caller owns pausing and returning to the game. */
export class FeedbackPanel {
  readonly element: HTMLElement;
  private busy = false;
  private disposed = false;
  private nicknameEdited = false;
  private requestId: string | null = null;
  private draftSignature = '';
  private controller: AbortController | null = null;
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
      <form id="feedback-form" novalidate>
        <fieldset class="feedback-kind"><legend>ЩО НАДСИЛАЄМО?</legend><div><label><input type="radio" name="feedback-type" value="idea" checked><span>✦ Ідею</span></label><label><input type="radio" name="feedback-type" value="bug"><span>⚒ Помилку</span></label></div></fieldset>
        <div class="feedback-field"><label for="feedback-message" id="feedback-message-label">ЩО ВАРТО ДОДАТИ?</label><textarea id="feedback-message" name="message" rows="5" minlength="10" maxlength="2000" placeholder="Опиши свою ідею: що зміниться і чому це буде цікаво." aria-describedby="feedback-message-note feedback-count" required></textarea><div class="feedback-field-note"><span id="feedback-message-note">Від 10 до 2000 символів.</span><span id="feedback-count">0 / 2000</span></div></div>
        <div class="feedback-field"><label for="feedback-nickname">ТВІЙ НІК <span>НЕОБОВ’ЯЗКОВО</span></label><input id="feedback-nickname" name="nickname" autocomplete="nickname" maxlength="40" placeholder="Можна залишити анонімно" aria-describedby="feedback-nickname-note"><small id="feedback-nickname-note">Якщо вказуєш нік — від 3 до 20 символів.</small></div>
        <div class="feedback-trap" aria-hidden="true"><label for="feedback-website">Website</label><input id="feedback-website" name="website" autocomplete="off" tabindex="-1"></div>
        <p class="feedback-privacy">Повідомлення отримає розробник. Воно не публікується в таблиці рейтингу.</p>
        <div id="feedback-status" class="feedback-status" role="status" aria-live="polite"></div>
        <button id="feedback-submit" class="primary" type="submit">Надіслати <span>→</span></button>
      </form>`;
    host.append(this.element);
    this.node<HTMLButtonElement>('#feedback-close').onclick = () => this.options.onClose();
    this.node<HTMLFormElement>('#feedback-form').onsubmit = event => { event.preventDefault(); void this.submit(); };
    this.node<HTMLTextAreaElement>('#feedback-message').oninput = () => this.changed();
    this.node<HTMLInputElement>('#feedback-nickname').oninput = () => { this.nicknameEdited = true; this.changed(); };
    for (const radio of this.element.querySelectorAll<HTMLInputElement>('[name="feedback-type"]')) radio.onchange = () => { this.updateType(); this.changed(); };
    this.updateType();
  }

  show(): void {
    if (this.disposed) return;
    this.element.hidden = false;
    if (!this.nicknameEdited) this.node<HTMLInputElement>('#feedback-nickname').value = this.options.getNickname();
    this.updateCount();
  }

  hide(): void { this.element.hidden = true; }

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
    if (!this.requestId || signature !== this.draftSignature) { this.requestId = crypto.randomUUID(); this.draftSignature = signature; }
    const requestId = this.requestId;
    const controller = new AbortController(); this.controller = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    this.setBusy(true); this.status('Надсилаємо повідомлення…');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, ...draft }), signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
      });
      const result = await response.json().catch(() => null) as { accepted?: unknown; id?: unknown; error?: { message?: unknown } } | null;
      if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'Не вдалося надіслати повідомлення. Спробуй ще раз.');
      if (result?.accepted !== true || result.id !== requestId) throw new Error('Сервер не підтвердив отримання. Спробуй надіслати ще раз.');
      if (this.disposed) return;
      this.node<HTMLTextAreaElement>('#feedback-message').value = '';
      this.node<HTMLInputElement>('#feedback-website').value = '';
      this.requestId = null; this.draftSignature = ''; this.updateCount();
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
    this.element.remove();
  }
}
