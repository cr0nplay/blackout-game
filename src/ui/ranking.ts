import './ranking.css';
import { RankingClient, RankingError, type RankingEntry, type OnlineAttempt, type RankingConfig } from '../ranking/client';

interface RankingPanelOptions {
  client: RankingClient;
  onClose: () => void;
  onProfileReady?: () => void;
  onLocalRecords?: () => void;
}
interface TurnstileAPI {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
}
let turnstileScript: Promise<TurnstileAPI> | null = null;
function loadTurnstile(): Promise<TurnstileAPI> {
  const current = (window as unknown as { turnstile?: TurnstileAPI }).turnstile;
  if (current) return Promise.resolve(current);
  if (turnstileScript) return turnstileScript;
  turnstileScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true; script.defer = true;
    const timeout = window.setTimeout(() => fail(), 15_000);
    function fail() { clearTimeout(timeout); script.remove(); turnstileScript = null; reject(new RankingError('TURNSTILE_UNAVAILABLE', 'Перевірка Cloudflare недоступна. Можна продовжити локально.')); }
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timeout);
      const api = (window as unknown as { turnstile?: TurnstileAPI }).turnstile;
      if (api) resolve(api); else fail();
    };
    document.head.append(script);
  });
  return turnstileScript;
}

function formatScore(score: number): string { return Math.max(0, score).toLocaleString('uk-UA'); }
const DTEK_JOKE_DATE = 'Завтра*';
function formatDate(dateISO: string): string {
  const date = new Date(dateISO);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' }).format(date);
}

/** Owns only online views. The caller keeps the actual game paused while it is open. */
export class RankingPanel {
  readonly element: HTMLElement;
  private client: RankingClient;
  private tab: 'all' | 'week' | 'attempts' = 'all';
  private generation = 0;
  private visible = false;
  private profileOnly = false;
  private busy = false;
  private challengeId: string | null = null;
  private challengeApi: TurnstileAPI | null = null;
  private rejectChallenge: ((reason?: unknown) => void) | null = null;
  private challengeTimeout: number | null = null;
  private challengeVersion = 0;
  private node = <T extends HTMLElement = HTMLElement>(selector: string): T => this.element.querySelector<T>(selector)!;

  constructor(host: HTMLElement, private options: RankingPanelOptions) {
    this.client = options.client;
    this.element = document.createElement('section');
    this.element.id = 'ranking-modal'; this.element.className = 'modal ranking-modal'; this.element.hidden = true;
    this.element.setAttribute('role', 'dialog'); this.element.setAttribute('aria-modal', 'true'); this.element.setAttribute('aria-labelledby', 'ranking-title');
    this.element.innerHTML = `<div class="ranking-heading"><div><div class="eyebrow">ОДИН РАЙОН. СПІЛЬНИЙ ГРАФІК.</div><h2 id="ranking-title">ГЛОБАЛЬНИЙ РЕЙТИНГ<span>.</span></h2></div><button class="ranking-close" type="button" aria-label="Закрити глобальний рейтинг">✕</button></div>
      <p class="ranking-note" id="ranking-intro">Ваш нік — для сусідів. Реєстрація та електронна пошта не потрібні.</p>
      <div class="ranking-identity" id="ranking-identity" hidden><div><span>ВАШ ПРОФІЛЬ</span><strong id="ranking-current-nick"></strong></div><button type="button" id="ranking-edit-name">Змінити нік</button></div>
      <form class="ranking-profile" id="ranking-profile"><div class="ranking-name-field"><label for="ranking-nickname">НІК ДИСПЕТЧЕРА</label><input id="ranking-nickname" name="nickname" autocomplete="nickname" maxlength="40" placeholder="Наприклад, ЄСвітло" aria-describedby="ranking-profile-note" required></div><button id="ranking-save-name" type="submit">Зберегти нік</button></form>
      <p class="ranking-note" id="ranking-profile-note">Від 3 до 20 символів. Профіль зберігається в цьому браузері. Зміна ніку — не частіше разу на хвилину.</p>
      <div class="ranking-challenge" id="ranking-challenge"></div>
      <div class="ranking-toolbar"><div class="ranking-status" id="ranking-status" role="status" aria-live="polite"></div><button class="ranking-refresh" id="ranking-refresh" type="button">↻ Оновити</button></div>
      <div class="ranking-content"><div class="ranking-tabs" role="tablist" aria-label="Період рейтингу"><button id="ranking-tab-all" type="button" role="tab" data-ranking-tab="all" aria-controls="ranking-results">Усі часи</button><button id="ranking-tab-week" type="button" role="tab" data-ranking-tab="week" aria-controls="ranking-results">Цей тиждень</button><button id="ranking-tab-attempts" type="button" role="tab" data-ranking-tab="attempts" aria-controls="ranking-results">Мої спроби</button></div>
      <div class="ranking-stats"><div class="ranking-stat"><span>МОЄ МІСЦЕ</span><strong id="ranking-my-place">—</strong></div><div class="ranking-stat"><span>ОСОБИСТИЙ РЕКОРД</span><strong id="ranking-personal-best">—</strong></div><div class="ranking-stat"><span>ПЕРІОД</span><strong id="ranking-period">Усі часи</strong></div></div>
      <div class="ranking-table-wrap" id="ranking-results" role="tabpanel" tabindex="0" aria-labelledby="ranking-tab-all"><table class="ranking-table"><thead><tr><th scope="col" id="ranking-place-heading">МІСЦЕ</th><th scope="col" id="ranking-player-heading">ДИСПЕТЧЕР</th><th scope="col">ОЧКИ</th><th scope="col">ДАТА · КИЇВ</th></tr></thead><tbody id="ranking-rows"></tbody></table></div></div>
      <div class="ranking-bottom"><div class="ranking-bottom-copy"><p class="ranking-note" id="ranking-footer-note">Попередні локальні результати не можна перевірити заднім числом. Вони збережені окремо. Нові партії потрапляють у рейтинг після серверної перевірки.</p><p class="ranking-note ranking-joke-explainer" id="ranking-joke-explainer" hidden>*Завтра оновлюється щодня.</p></div><div class="ranking-bottom-actions"><button class="ranking-offline" id="ranking-local-records" type="button">Мої локальні рекорди</button><button class="ranking-offline" id="ranking-offline" type="button">Повернутися до гри</button></div></div>`;
    host.append(this.element);
    this.node<HTMLButtonElement>('.ranking-close').onclick = () => this.close();
    this.node<HTMLButtonElement>('#ranking-offline').onclick = () => this.close();
    this.node<HTMLButtonElement>('#ranking-local-records').onclick = () => { this.hide(); this.options.onLocalRecords?.(); };
    this.node<HTMLButtonElement>('#ranking-refresh').onclick = () => { void this.refresh(); };
    this.node<HTMLButtonElement>('#ranking-edit-name').onclick = () => {
      this.node('#ranking-profile').hidden = false; this.node('#ranking-profile-note').hidden = false;
      this.node<HTMLInputElement>('#ranking-nickname').focus();
    };
    this.node<HTMLFormElement>('#ranking-profile').onsubmit = event => { event.preventDefault(); void this.saveProfile(); };
    const tabs = Array.from(this.element.querySelectorAll<HTMLButtonElement>('[data-ranking-tab]'));
    for (const button of tabs) {
      button.onclick = () => { this.tab = button.dataset.rankingTab as typeof this.tab; this.updateTabs(); void this.refresh(); };
      button.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const current = tabs.indexOf(button);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        tabs[index].click(); tabs[index].focus();
      };
    }
    this.updateTabs(); this.renderEmpty('Поки немає підтверджених результатів.');
  }

  show(options: { profileOnly?: boolean } = {}): void {
    this.generation++; this.visible = true; this.profileOnly = options.profileOnly ?? false;
    this.element.hidden = false; this.element.dataset.profileOnly = String(this.profileOnly);
    this.node<HTMLInputElement>('#ranking-nickname').value = this.client.player?.nickname ?? '';
    this.node('#ranking-joke-explainer').hidden = true;
    this.node('#ranking-intro').textContent = this.profileOnly ? 'Для рейтингової партії потрібні нік та зв’язок із сервером. Реєстрація й електронна пошта не потрібні.' : 'Ваш нік — для сусідів. Реєстрація та електронна пошта не потрібні.';
    this.node('#ranking-save-name').textContent = this.profileOnly ? 'Зберегти та продовжити' : this.client.player ? 'Змінити нік' : 'Зберегти нік';
    this.node('#ranking-offline').textContent = this.profileOnly ? 'Повернутися до меню' : 'Повернутися до гри';
    this.node('#ranking-refresh').hidden = this.profileOnly;
    this.node<HTMLButtonElement>('#ranking-refresh').disabled = false;
    this.updateProfile();
    this.node('#ranking-footer-note').textContent = this.profileOnly ? 'Локальні рекорди збережені окремо. Для нової зміни потрібне підключення до рейтингу.' : 'У таблиці — найкраща завершена партія кожного гравця. Усі підтверджені спроби зберігаються окремо.';
    this.setSubmissionStatus(this.profileOnly ? 'Старі локальні рекорди залишаться на місці.' : 'Завантажуємо підтверджені результати…');
    this.updateTabs();
    if (!this.profileOnly) void this.refresh();
    if (this.profileOnly) requestAnimationFrame(() => { if (this.visible) this.node<HTMLInputElement>('#ranking-nickname').focus({ preventScroll: true }); });
  }

  hide(): void { this.visible = false; this.generation++; this.element.hidden = true; this.cancelChallenge(); }
  private close(): void { if (this.client.needsProfile) this.client.dismissProfilePrompt(); this.hide(); this.options.onClose(); }
  dispose(): void { this.hide(); this.element.remove(); }

  setSubmissionStatus(message: string, error = false): void {
    this.node('#ranking-status').textContent = message;
    this.node('#ranking-status').dataset.error = String(error);
  }

  private updateProfile(): void {
    const hasProfile = !this.client.needsProfile && !this.profileOnly;
    this.node('#ranking-identity').hidden = !hasProfile;
    this.node('#ranking-profile').hidden = hasProfile;
    this.node('#ranking-profile-note').hidden = hasProfile;
    this.node('#ranking-current-nick').textContent = this.client.player?.nickname ?? '';
  }

  private updateTabs(): void {
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-ranking-tab]')) {
      const selected = button.dataset.rankingTab === this.tab;
      button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
    }
    this.node('#ranking-results').setAttribute('aria-labelledby', `ranking-tab-${this.tab}`);
    this.node('#ranking-period').textContent = this.tab === 'all' ? 'Усі часи' : this.tab === 'week' ? 'Понеділок — неділя · UTC' : 'Усі мої спроби';
    this.node('#ranking-place-heading').textContent = this.tab === 'attempts' ? '№' : 'МІСЦЕ';
    this.node('#ranking-player-heading').textContent = this.tab === 'attempts' ? 'СПРОБА' : 'ДИСПЕТЧЕР';
  }

  private async saveProfile(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const button = this.node<HTMLButtonElement>('#ranking-save-name'); button.disabled = true;
    const generation = this.generation;
    this.setSubmissionStatus('Зберігаємо нік…');
    try {
      await this.client.createOrRename(this.node<HTMLInputElement>('#ranking-nickname').value);
      if (!this.visible || generation !== this.generation) return;
      this.node<HTMLInputElement>('#ranking-nickname').value = this.client.player!.nickname;
      this.setSubmissionStatus(this.client.credentialsPersisted ? 'Нік збережено. Наступна нова партія може потрапити до рейтингу.' : 'Нік створено на цей сеанс. Браузер не дозволяє зберегти профіль після закриття.', !this.client.credentialsPersisted);
      this.options.onProfileReady?.();
      if (this.profileOnly) this.close();
      else { this.node('#ranking-save-name').textContent = 'Змінити нік'; this.updateProfile(); void this.refresh(); }
    } catch (error) { if (this.visible && generation === this.generation) this.showError(error); }
    finally { this.busy = false; button.disabled = false; }
  }

  async refresh(): Promise<void> {
    const generation = ++this.generation, tab = this.tab;
    const button = this.node<HTMLButtonElement>('#ranking-refresh'); button.disabled = true;
    this.setSubmissionStatus('Завантажуємо підтверджені результати…');
    this.node('#ranking-results').setAttribute('aria-busy', 'true');
    try {
      if (tab === 'attempts') {
        if (this.client.needsProfile) { this.renderEmpty('Оберіть нік вище, щоб бачити свої підтверджені спроби. Локальна історія доступна в «МОЇ РЕКОРДИ».'); this.node('#ranking-my-place').textContent = '—'; this.node('#ranking-personal-best').textContent = '—'; this.setSubmissionStatus('Для рейтингової партії спершу оберіть нік.'); return; }
        const result = await this.client.attempts();
        if (!this.visible || generation !== this.generation) return;
        this.node('#ranking-my-place').textContent = '—'; this.node('#ranking-personal-best').textContent = formatScore(result.personalBest);
        this.renderRows(result.attempts);
        this.setSubmissionStatus(result.attempts.length ? `Останні підтверджені спроби: ${result.attempts.length}.` : 'Завершіть нову рейтингову партію — і вона з’явиться тут.');
      } else {
        const result = await this.client.leaderboard(tab);
        if (!this.visible || generation !== this.generation) return;
        this.node('#ranking-my-place').textContent = result.myRank ? `#${result.myRank.rank}` : '—'; this.node('#ranking-personal-best').textContent = formatScore(result.personalBest);
        this.renderRows(result.entries);
        this.setSubmissionStatus(tab === 'week' ? 'Тиждень починається в понеділок о 00:00 UTC.' : 'Лише перевірені сервером завершені партії.');
      }
    } catch (error) {
      if (this.visible && generation === this.generation) { this.renderEmpty('Рейтинг зараз недоступний. Ваші локальні рекорди залишилися в «МОЇ РЕКОРДИ».'); this.showError(error); }
    } finally {
      if (generation === this.generation) { button.disabled = false; this.node('#ranking-results').setAttribute('aria-busy', 'false'); }
    }
  }

  private renderEmpty(message: string, withJoke = false): void {
    this.node('#ranking-joke-explainer').hidden = !withJoke;
    const row = document.createElement('tr'), cell = document.createElement('td');
    cell.colSpan = 4; cell.className = 'ranking-empty'; cell.textContent = message; row.append(cell);
    this.node('#ranking-rows').replaceChildren(...(withJoke ? [this.jokeRow(), row] : [row]));
  }

  private jokeRow(): HTMLTableRowElement {
    const row = document.createElement('tr'); row.className = 'ranking-joke';
    const place = document.createElement('td'); place.textContent = '#0';
    const player = document.createElement('td'); player.className = 'ranking-player-name'; player.textContent = 'ДТЕК';
    const note = document.createElement('small'); note.className = 'ranking-joke-note'; note.textContent = 'Поза конкурсом'; player.append(note);
    const score = document.createElement('td'); score.textContent = '∞'; score.setAttribute('aria-label', 'Нескінченні очки — жартівливий запис');
    const date = document.createElement('td'); date.className = 'ranking-date'; date.textContent = DTEK_JOKE_DATE;
    row.append(place, player, score, date); return row;
  }

  private renderRows(entries: Array<RankingEntry | OnlineAttempt>): void {
    this.node('#ranking-joke-explainer').hidden = this.tab === 'attempts';
    if (!entries.length) { this.renderEmpty('Світло є, рекордів ще немає. Перша завершена партія може бути твоєю.', this.tab !== 'attempts'); return; }
    const rows = entries.map((entry, index) => {
      const row = document.createElement('tr');
      const isRank = 'nickname' in entry;
      row.dataset.me = String(isRank && entry.playerId === this.client.player?.playerId);
      const place = document.createElement('td'); place.textContent = isRank ? `#${entry.rank}` : String(index + 1);
      const player = document.createElement('td'); player.className = 'ranking-player-name'; player.textContent = isRank ? entry.nickname : `${entry.lines} рядів · серія ${entry.maxCombo}`;
      const score = document.createElement('td'); score.textContent = formatScore(entry.score);
      const date = document.createElement('td'); date.className = 'ranking-date'; date.textContent = formatDate(entry.dateISO);
      row.append(place, player, score, date); return row;
    });
    this.node('#ranking-rows').replaceChildren(...(this.tab === 'attempts' ? rows : [this.jokeRow(), ...rows]));
  }

  private showError(error: unknown): void {
    this.setSubmissionStatus(error instanceof RankingError ? error.message : 'Не вдалося відкрити рейтинг. Перевірте з’єднання й спробуйте ще раз.', true);
  }

  private cancelChallenge(): void {
    this.challengeVersion++;
    this.rejectChallenge?.(new RankingError('TURNSTILE_CANCELLED', 'Перевірку скасовано. Можна продовжити локально.'));
    this.rejectChallenge = null;
    if (this.challengeTimeout !== null) { clearTimeout(this.challengeTimeout); this.challengeTimeout = null; }
    if (this.challengeApi && this.challengeId !== null) this.challengeApi.remove(this.challengeId);
    this.challengeId = null; this.challengeApi = null; this.node('#ranking-challenge').replaceChildren();
  }

  /** Call while #ranking-modal is the active modal if a configured challenge needs user interaction. */
  getTurnstileToken(config?: RankingConfig): Promise<string | undefined> {
    this.cancelChallenge();
    const version = this.challengeVersion;
    return new Promise<string | undefined>((resolve, reject) => {
      let settled = false;
      this.rejectChallenge = reject;
      const finish = (token?: string, error?: unknown) => {
        if (settled || version !== this.challengeVersion) return;
        settled = true; this.rejectChallenge = null;
        if (this.challengeTimeout !== null) { clearTimeout(this.challengeTimeout); this.challengeTimeout = null; }
        if (this.challengeApi && this.challengeId !== null) this.challengeApi.remove(this.challengeId);
        this.challengeId = null; this.challengeApi = null; this.node('#ranking-challenge').replaceChildren();
        if (error) reject(error); else resolve(token);
      };
      void (async () => {
        const settings = config ?? await this.client.getConfig();
        if (version !== this.challengeVersion) return;
        if (!settings.turnstileRequired) { finish(); return; }
        if (!settings.turnstileSiteKey) throw new RankingError('TURNSTILE_CONFIG', 'Перевірку рейтингу ще не налаштовано. Партію не розпочато.');
        if (!this.visible) throw new RankingError('TURNSTILE_HIDDEN', 'Відкрийте глобальний рейтинг, щоб пройти перевірку Cloudflare.');
        const api = await loadTurnstile();
        if (version !== this.challengeVersion) return;
        this.setSubmissionStatus('Підтвердьте перевірку Cloudflare для нової партії.');
        this.challengeApi = api;
        const failed = () => finish(undefined, new RankingError('TURNSTILE_FAILED', 'Перевірку не завершено. Спробуйте знову або грайте локально.'));
        this.challengeTimeout = window.setTimeout(failed, 120_000);
        const widgetId = api.render(this.node('#ranking-challenge'), {
          sitekey: settings.turnstileSiteKey, theme: 'dark', action: 'ranked_session',
          callback: (token: string) => { if (version === this.challengeVersion) { this.setSubmissionStatus('Перевірку пройдено.'); finish(token); } }, 'error-callback': failed, 'expired-callback': failed,
        });
        if (settled || version !== this.challengeVersion) api.remove(widgetId); else this.challengeId = widgetId;
      })().catch(error => finish(undefined, error));
    });
  }
}
