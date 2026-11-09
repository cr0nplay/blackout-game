import './admin-feedback.css';

type FeedbackStatus = 'new' | 'reviewed' | 'resolved';
interface FeedbackItem {
  id: string;
  kind: 'idea' | 'bug';
  nickname: string;
  message: string;
  createdAt: number;
  status: FeedbackStatus;
  reply: string | null;
  repliedAt: number | null;
  canReadReply?: boolean;
}
interface Draft { status: FeedbackStatus; reply: string }

const labels: Record<FeedbackStatus, string> = { new: 'Нове', reviewed: 'На розгляді', resolved: 'Вирішено' };
const host = document.querySelector<HTMLElement>('#admin-feedback')!;
host.innerHTML = `<header class="admin-heading"><div><p class="eyebrow">ПРИВАТНА ДИСПЕТЧЕРСЬКА</p><h1>Ідеї та помилки<span>.</span></h1></div><a href="/">← До гри</a></header>
  <section id="admin-login-panel" class="panel"><h2>Вхід розробника</h2><p>Введи ключ доступу до звернень. Ключ діє лише в цій вкладці до виходу або перезавантаження.</p><form id="admin-login"><label for="admin-token">Ключ доступу</label><input id="admin-token" type="password" autocomplete="off" spellcheck="false" required><button class="primary" type="submit">Відкрити звернення</button></form></section>
  <div id="admin-status" role="status" aria-live="polite"></div>
  <section id="admin-workspace" hidden><div class="admin-toolbar panel"><label for="admin-filter">Показати<select id="admin-filter"><option value="all">Усі звернення</option><option value="new">Нові</option><option value="reviewed">На розгляді</option><option value="resolved">Вирішені</option></select></label><button id="admin-refresh" type="button">Оновити</button><button id="admin-logout" type="button">Вийти</button></div><p class="admin-note">Останні 100 звернень. Відповідь бачить автор у «Мої звернення» в тому браузері, з якого надіслав повідомлення. Для старих анонімних звернень доступ автора не створювався — відновити його неможливо.</p><p id="admin-count"></p><div id="admin-list"></div></section>`;

const node = <T extends HTMLElement = HTMLElement>(selector: string): T => host.querySelector<T>(selector)!;
let token = '';
let items: FeedbackItem[] = [];
const drafts = new Map<string, Draft>();
const saving = new Set<string>();
const controllers = new Set<AbortController>();
let loading = false;
let session = 0;
const date = (value: number) => new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv' }).format(value);

function message(text: string, error = false): void {
  node('#admin-status').textContent = text;
  node('#admin-status').dataset.error = String(error);
}

function validItem(value: unknown): value is FeedbackItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<FeedbackItem>;
  return typeof item.id === 'string' && (item.kind === 'idea' || item.kind === 'bug') && typeof item.nickname === 'string'
    && typeof item.message === 'string' && typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
    && typeof item.status === 'string' && Object.hasOwn(labels, item.status)
    && (item.reply === null || typeof item.reply === 'string') && (item.repliedAt === null || (typeof item.repliedAt === 'number' && Number.isFinite(item.repliedAt)));
}

async function api(method: 'GET' | 'POST', body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  controllers.add(controller);
  const timer = window.setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch('/api/feedback/admin', {
      method, headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : response.status === 401 || response.status === 403 ? 'Ключ доступу не прийнято.' : 'Сервер не зміг виконати запит. Спробуй ще раз.');
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Сервер не встиг відповісти. Спробуй ще раз.');
    if (error instanceof TypeError) throw new Error('Не вдалося з’єднатися із сервером. Перевір інтернет і спробуй ще раз.');
    throw error;
  } finally { clearTimeout(timer); controllers.delete(controller); }
}

function setLoading(value: boolean): void {
  loading = value;
  node<HTMLButtonElement>('#admin-login button').disabled = value;
  node<HTMLButtonElement>('#admin-refresh').disabled = value;
  node('#admin-list').setAttribute('aria-busy', String(value));
}

async function refresh(login = false): Promise<void> {
  if (loading) return;
  const version = session;
  setLoading(true); message('Завантажуємо звернення…');
  try {
    const result = await api('GET') as { items?: unknown } | null;
    if (version !== session) return;
    if (!Array.isArray(result?.items) || !result.items.every(validItem)) throw new Error('Сервер повернув неповні дані. Спробуй оновити ще раз.');
    items = result.items;
    node('#admin-login-panel').hidden = true;
    node('#admin-workspace').hidden = false;
    node<HTMLInputElement>('#admin-token').value = '';
    render(); message('Звернення оновлено.');
  } catch (error) {
    if (version !== session) return;
    if (login) token = '';
    message(error instanceof Error ? error.message : 'Не вдалося завантажити звернення.', true);
  } finally { if (version === session) setLoading(false); }
}

function appendText(parent: HTMLElement, tag: string, text: string, className?: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element); return element;
}

function remember(item: FeedbackItem, reply: string, status: FeedbackStatus): void {
  if (reply === (item.reply ?? '') && status === item.status) drafts.delete(item.id);
  else drafts.set(item.id, { reply, status });
}

function render(): void {
  const list = node('#admin-list'); list.replaceChildren();
  const filter = node<HTMLSelectElement>('#admin-filter').value;
  const visible = items.filter(item => filter === 'all' || item.status === filter);
  node('#admin-count').textContent = `Показано: ${visible.length} із ${items.length}`;
  if (!visible.length) { appendText(list, 'p', items.length ? 'У цьому статусі звернень немає.' : 'Звернень поки немає.', 'panel empty'); return; }
  for (const item of visible) {
    const draft = drafts.get(item.id) ?? { reply: item.reply ?? '', status: item.status };
    const card = document.createElement('article'); card.className = 'panel feedback-card'; card.dataset.id = item.id;
    const heading = appendText(card, 'div', '', 'feedback-card-heading');
    appendText(heading, 'h2', item.kind === 'bug' ? '⚒ Помилка' : '✦ Ідея');
    appendText(heading, 'span', labels[item.status], `status-badge status-${item.status}`);
    appendText(card, 'p', `${item.nickname || 'Анонімно'} · ${date(item.createdAt)}`, 'feedback-meta');
    appendText(card, 'p', item.message, 'feedback-message');
    if (item.canReadReply === false) appendText(card, 'p', 'Старе анонімне звернення: автор не зможе прочитати відповідь. Можна зберегти статус і примітку для розробника.', 'feedback-delivery-note');
    if (item.repliedAt !== null) appendText(card, 'p', `Остання відповідь: ${date(item.repliedAt)}`, 'feedback-meta');
    const form = document.createElement('form'); form.className = 'reply-form';
    const statusLabel = document.createElement('label'); statusLabel.textContent = 'Статус звернення';
    const select = document.createElement('select'); select.name = 'status';
    for (const status of Object.keys(labels) as FeedbackStatus[]) { const option = new Option(labels[status], status); select.add(option); }
    select.value = draft.status; statusLabel.append(select);
    const replyLabel = document.createElement('label'); replyLabel.textContent = 'Відповідь розробника';
    const textarea = document.createElement('textarea'); textarea.name = 'reply'; textarea.rows = 4; textarea.maxLength = 2000;
    textarea.value = draft.reply; textarea.placeholder = 'Напиши, що вирішили або в якому оновленні буде зміна.'; replyLabel.append(textarea);
    const note = document.createElement('p'); note.className = 'draft-note';
    const updateDraft = () => {
      remember(item, textarea.value, select.value as FeedbackStatus);
      note.textContent = `${Array.from(textarea.value).length} / 2000${drafts.has(item.id) ? ' · Є незбережені зміни' : ''}`;
    };
    textarea.oninput = updateDraft; select.onchange = updateDraft; updateDraft();
    const result = document.createElement('p'); result.className = 'save-status'; result.setAttribute('role', 'status'); result.setAttribute('aria-live', 'polite');
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'primary'; submit.textContent = saving.has(item.id) ? 'Зберігаємо…' : 'Зберегти відповідь і статус';
    for (const control of [textarea, select, submit]) control.disabled = saving.has(item.id);
    form.append(statusLabel, replyLabel, note, result, submit); card.append(form); list.append(card);
    form.onsubmit = event => {
      event.preventDefault();
      void save(item, textarea, select, submit, result);
    };
  }
}

async function save(item: FeedbackItem, textarea: HTMLTextAreaElement, select: HTMLSelectElement, submit: HTMLButtonElement, result: HTMLElement): Promise<void> {
  if (saving.has(item.id)) return;
  const reply = textarea.value.trim();
  if (Array.from(reply).length > 2000) { result.textContent = 'Відповідь має містити до 2000 символів.'; result.dataset.error = 'true'; return; }
  const status = select.value as FeedbackStatus;
  const version = session;
  remember(item, textarea.value, status); saving.add(item.id);
  for (const control of [textarea, select, submit]) control.disabled = true;
  submit.textContent = 'Зберігаємо…'; result.textContent = 'Зберігаємо відповідь…'; result.dataset.error = 'false';
  try {
    const response = await api('POST', { id: item.id, status, reply }) as { item?: unknown } | null;
    if (version !== session) return;
    if (!validItem(response?.item) || response.item.id !== item.id) throw new Error('Сервер не підтвердив збереження. Спробуй ще раз.');
    const saved = response.item;
    items = items.map(current => current.id === item.id ? saved : current);
    drafts.delete(item.id); saving.delete(item.id);
    render(); message(saved.canReadReply === false ? 'Статус і примітку збережено для розробника. Автор цього старого звернення не має доступу до відповіді.' : 'Відповідь і статус збережено. Автор побачить їх у «Мої звернення».');
  } catch (error) {
    if (version !== session) return;
    result.textContent = `${error instanceof Error ? error.message : 'Не вдалося зберегти відповідь.'} Чернетка залишається у формі.`;
    result.dataset.error = 'true';
  } finally {
    if (version === session) {
      saving.delete(item.id);
      for (const control of [textarea, select, submit]) control.disabled = false;
      submit.textContent = 'Зберегти відповідь і статус';
    }
  }
}

node<HTMLFormElement>('#admin-login').onsubmit = event => {
  event.preventDefault();
  const value = node<HTMLInputElement>('#admin-token').value.trim();
  if (!value) { message('Введи ключ доступу.', true); return; }
  token = value; void refresh(true);
};
node<HTMLButtonElement>('#admin-refresh').onclick = () => void refresh();
node<HTMLSelectElement>('#admin-filter').onchange = render;
node<HTMLButtonElement>('#admin-logout').onclick = () => {
  session++; token = ''; items = []; drafts.clear(); saving.clear();
  for (const controller of controllers) controller.abort(); controllers.clear();
  node('#admin-list').replaceChildren(); node('#admin-workspace').hidden = true; node('#admin-login-panel').hidden = false;
  node<HTMLInputElement>('#admin-token').value = ''; setLoading(false); message('Вихід виконано.'); node('#admin-token').focus();
};
