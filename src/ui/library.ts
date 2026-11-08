import './library.css';
import { UI_BALANCE } from '../game/config';
import { AudioManager, type SoundCue } from '../systems/audio';
import { DISPATCHER_LINES, RESIDENT_LINES, RESTORATION_LINE } from '../systems/dialogue';
import { CONTEXT_LINES, CREW_LINES, DISPATCHER_SECRET_LINE, IRRITATED_LINES } from '../systems/characters';
import { MediaPlayer, loadManifest, type MediaManifest } from '../systems/media';
import { getBestAttempts, markGalleryViewed, type Attempt, type Progress, type Settings } from '../systems/storage';
import { readingDuration, Typewriter } from '../systems/text';

type Category = 'scene' | 'dialogue' | 'effect';
interface GalleryEntry { id: string; title: string; category: Category; description: string; mediaId?: string; quote?: string; thumbnail?: string; effect?: string }
interface LibraryOptions {
  onClose: () => void;
  audio: AudioManager;
  getSettings: () => Settings;
  progress: Progress;
  onProgress: () => void;
}

const SCENES = [
  ['blackout_city', 'Великий блекаут', 'Чотири ряди, один трансформатор і дуже невдалий вечір.'],
  ['repair_crew', 'Горе-бригада', 'Приїхали. Покращили. За документами вже полагодили.'],
  ['angry_resident_gamer', 'Геймер біля вікна', 'Катка закінчилась раніше за графік.'],
  ['angry_resident_man', 'Сусід у майці', 'Вийшов перевірити, чи всім однаково темно.'],
  ['angry_resident_woman', 'Сусідка з горнятком', 'Чайник не встиг. Сусідка встигла все сказати.'],
  ['dispatcher_coffee', 'Кавова перерва', 'У диспетчерській усе стабільно. Особливо кава.'],
  ['dispatcher_shrug', 'Відповідь диспетчера', 'Звернення дуже важливе. Залишайтесь у темряві.'],
  ['dispatcher_button', 'Велика червона кнопка', 'Натиснули впевнено. Наслідки уточнюються.'],
  ['dispatcher_monitor', 'Монітор згас', 'Графік залишився тільки в пам’яті диспетчера.'],
  ['scheduled_outage', 'Стабілізаційне відключення', 'Групи гаснуть за графіком. Свічка — поза графіком.'],
  ['emergency_outage_transition', 'Екстрене відключення', 'Без попередження. Попередження надішлемо пізніше.'],
  ['emergency_outage_loop', 'Аварійне освітлення', 'Ліхтарики є. Плану поки немає.'],
] as const;

export function galleryCatalog(manifest?: MediaManifest): GalleryEntry[] {
  const scenes: GalleryEntry[] = SCENES.map(([id, title, description]) => {
    const asset = manifest?.assets.find(candidate => candidate.id === id);
    return { id, title, category: 'scene', description, mediaId: id,
      thumbnail: asset?.frames?.[Math.floor(asset.frames.length * .55)] ?? `/art/gallery/${id}.webp` };
  });
  const dialogue: GalleryEntry[] = [
    ...RESIDENT_LINES.map((quote, index) => ({ id: `resident-line-${index}`, title: `Мешканець · ${String(index + 1).padStart(2, '0')}`, category: 'dialogue' as const, description: 'Репліка з вікна. Натисніть на текст, щоб показати його повністю.', quote })),
    ...DISPATCHER_LINES.map((quote, index) => ({ id: `dispatcher-line-${index}`, title: `Диспетчер · ${String(index + 1).padStart(2, '0')}`, category: 'dialogue' as const, description: 'Служба підтримки стабільної нестабільності.', quote })),
    { id: 'restoration-line', title: 'Світло повернулось', category: 'dialogue', description: 'Коротке свято до наступної події.', quote: RESTORATION_LINE },
    ...Object.entries(CONTEXT_LINES).flatMap(([kind, lines]) => lines.map((quote, index) => ({
      id: `dispatcher-context-${kind}-${index}`,
      title: `Диспетчер · ${{ scheduled: 'групи', emergency: 'аварія', crew: 'бригада', forecast: 'NEXT' }[kind]} ${index + 1}`,
      category: 'dialogue' as const, description: 'Реакція на поточну ситуацію в районі.', quote,
    }))),
    ...IRRITATED_LINES.map((quote, index) => ({ id: `dispatcher-irritated-${index}`, title: `Терпіння диспетчера · ${index + 1}`, category: 'dialogue' as const, description: 'Зайві натискання не прискорюють відновлення світла.', quote })),
    ...CREW_LINES.map((quote, index) => ({ id: `crew-line-${index}`, title: `Електрики · ${index + 1}`, category: 'dialogue' as const, description: 'Відповідь на запитання біля щитка.', quote })),
    { id: 'dispatcher-secret', title: 'Секретний графік', category: 'dialogue', description: 'Рідкісна відповідь диспетчера. Тут її можна повторити будь-коли.', quote: DISPATCHER_SECRET_LINE },
  ];
  const effects: GalleryEntry[] = [
    { id: 'clear-one', title: 'Один ряд · імпульс', category: 'effect', description: 'Невеликий електричний спалах. Ще одна година під контролем.', effect: 'clear-1' },
    { id: 'clear-two', title: 'Два ряди · розряд', category: 'effect', description: 'Подвійний розряд та іскри. Комбінація коштує більше за два одиночні ряди.', effect: 'clear-2' },
    { id: 'clear-three', title: 'Три ряди · ланцюгова реакція', category: 'effect', description: 'Три імпульси, потужні іскри та коротка тряска. Скорочені ефекти прибирають тряску.', effect: 'clear-3' },
    { id: 'forecast-swap', title: 'ДАЛІ ЗА ГРАФІКОМ', category: 'effect', description: 'Якщо графік не зміниться. NEXT обіцяє одне, а справжній мешок видає інше.', effect: 'forecast' },
  ];
  return [...scenes, ...dialogue, ...effects];
}

export function formatDuration(durationMs: number): string {
  const seconds = Math.floor(Math.max(0, durationMs) / 1000);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return (parts[0] ? parts : parts.slice(1)).map(value => String(value).padStart(2, '0')).join(':');
}

/** Standalone replay/records UI. It never owns or mutates a GameEngine. */
export class LibraryPanels {
  private gallery: HTMLElement;
  private records: HTMLElement;
  private entries: GalleryEntry[] = galleryCatalog();
  private player: MediaPlayer;
  private writer = new Typewriter();
  private selected: GalleryEntry | null = null;
  private filter: Category | 'all' = 'all';
  private recordsTab: 'best' | 'history' = 'best';
  private active: 'gallery' | 'records' | null = null;
  private generation = 0;
  private elapsedMs = 0;
  private durationMs = 0;
  private playing = false;
  private paused = false;
  private autoPaused = false;
  private voiceFiles: Record<string, string> = {};
  private resolveReady!:()=>void;
  private ready=new Promise<void>(resolve=>{this.resolveReady=resolve;});
  private readonly node = <T extends HTMLElement = HTMLElement>(selector: string): T => this.gallery.querySelector<T>(selector)!;

  constructor(host: HTMLElement, private options: LibraryOptions) {
    this.gallery = document.createElement('section');
    this.gallery.id = 'gallery-modal';
    this.gallery.className = 'modal library-modal';
    this.gallery.hidden = true;
    this.gallery.setAttribute('role', 'dialog');
    this.gallery.setAttribute('aria-modal', 'true');
    this.gallery.setAttribute('aria-labelledby', 'library-title');
    this.gallery.innerHTML = `<div class="library-header"><div><div class="eyebrow">АРХІВ СТАБІЛЬНОЇ НЕСТАБІЛЬНОСТІ</div><h2 id="library-title">ГАЛЕРЕЯ<span>.</span></h2></div><button class="library-close" aria-label="Закрити галерею">✕</button></div><div class="library-subline"><span>Усі епізоди доступні. Партія залишається на паузі.</span><b id="library-viewed"></b></div><div class="library-filters" aria-label="Розділи галереї"><button data-library-filter="all">Усе</button><button data-library-filter="scene">Сцени</button><button data-library-filter="dialogue">Репліки</button><button data-library-filter="effect">Ефекти</button></div><div class="library-body"><div class="library-viewer"><div class="library-stage" id="library-stage"><div class="library-stage-media" id="library-media"></div><div class="library-placeholder" id="library-placeholder">ϟ<span>Обери епізод праворуч</span></div></div><div class="library-viewer-info"><div class="eyebrow" id="library-kind">ГАЛЕРЕЯ</div><h3 id="library-entry-title">Один район. Усі його історії.</h3><p id="library-description">Переглядай сцени, слухай майбутні голоси або повторюй репліки — без наслідків для поточної гри.</p><div id="library-caption" class="library-caption" hidden></div><div class="library-player-buttons"><button id="library-play">▶ Відтворити</button><button id="library-repeat">↻ Спочатку</button><span id="library-time">00:00</span></div><div id="library-status" class="library-status" role="status">Текст можна показати повністю натисканням.</div></div></div><div class="library-grid" id="library-grid" aria-label="Епізоди"></div></div>`;
    this.records = document.createElement('section');
    this.records.id = 'records-modal';
    this.records.className = 'modal library-modal library-records';
    this.records.hidden = true;
    this.records.setAttribute('role', 'dialog');
    this.records.setAttribute('aria-modal', 'true');
    this.records.setAttribute('aria-labelledby', 'records-title');
    host.append(this.gallery, this.records);
    this.player = new MediaPlayer(this.node('#library-media'));
    this.player.onCue = cue => this.options.audio.play(cue.sound as SoundCue);
    this.node('.library-close').onclick = () => this.close();
    this.node('#library-play').onclick = () => {
      if (!this.selected) return;
      if (!this.playing) { void this.playSelected(); return; }
      if (this.paused) this.resume(false); else this.pause(false);
    };
    this.node('#library-repeat').onclick = () => { if (this.selected) void this.playSelected(); };
    for (const button of this.gallery.querySelectorAll<HTMLButtonElement>('[data-library-filter]')) {
      button.onclick = () => { this.filter = button.dataset.libraryFilter as Category | 'all'; this.renderCards(); };
    }
    void fetch('/media/voices.json').then(response => response.json()).then(value => {
      if (value?.voices && typeof value.voices === 'object') this.voiceFiles = Object.fromEntries(Object.entries(value.voices).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }).catch(() => {});
    this.renderCards();
  }

  async initialize(manifest?: MediaManifest): Promise<void> {
    const data = manifest ?? await loadManifest();
    this.player.setManifest(data);
    this.entries = galleryCatalog(data);
    this.resolveReady();
    if (this.active === 'gallery') this.renderCards();
  }

  showGallery(): void {
    this.stop();
    this.active = 'gallery';
    this.renderCards();
    if (this.selected) this.select(this.selected, false);
  }

  showRecords(): void {
    this.stop();
    this.active = 'records';
    this.renderRecords();
  }

  private renderCards(): void {
    const grid = this.node('#library-grid');
    const scrollTop = grid.scrollTop;
    const focusedId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-gallery-id]')?.dataset.galleryId;
    grid.replaceChildren();
    const viewed = this.options.progress.galleryViewed;
    this.node('#library-viewed').textContent = `Переглянуто ${this.entries.filter(entry => viewed.includes(entry.id)).length} / ${this.entries.length}`;
    for (const filter of this.gallery.querySelectorAll<HTMLButtonElement>('[data-library-filter]')) {
      filter.setAttribute('aria-pressed', String(filter.dataset.libraryFilter === this.filter));
    }
    for (const entry of this.entries.filter(candidate => this.filter === 'all' || candidate.category === this.filter)) {
      const button = document.createElement('button');
      button.className = 'library-card';
      button.dataset.galleryId = entry.id;
      button.setAttribute('aria-label', entry.title);
      button.classList.toggle('selected', entry.id === this.selected?.id);
      const preview = document.createElement('span');
      preview.className = `library-card-preview library-preview-${entry.category}`;
      if (entry.thumbnail) {
        const image = document.createElement('img');
        image.src = entry.thumbnail; image.alt = ''; image.loading = 'lazy';
        image.onerror = () => { image.remove(); preview.textContent = 'ϟ'; };
        preview.append(image);
      } else preview.textContent = entry.quote ? '“' : entry.effect === 'forecast' ? 'ϟϟ\nϟϟ' : 'ϟ';
      const name = document.createElement('strong'); name.textContent = entry.title;
      const category = document.createElement('small');
      category.textContent = `${entry.category === 'scene' ? 'СЦЕНА' : entry.category === 'dialogue' ? 'РЕПЛІКА' : 'ЕФЕКТ'}${viewed.includes(entry.id) ? ' · ПЕРЕГЛЯНУТО' : ''}`;
      button.append(preview, name, category);
      button.onclick = () => this.select(entry, true);
      grid.append(button);
    }
    grid.scrollTop = scrollTop;
    if (focusedId) [...grid.querySelectorAll<HTMLButtonElement>('[data-gallery-id]')].find(button => button.dataset.galleryId === focusedId)?.focus({ preventScroll: true });
  }

  private select(entry: GalleryEntry, play: boolean): void {
    this.stopPlayback();
    this.selected = entry;
    this.node('#library-entry-title').textContent = entry.title;
    this.node('#library-description').textContent = entry.description;
    this.node('#library-kind').textContent = entry.category === 'scene' ? 'СЮЖЕТНА СЦЕНА' : entry.category === 'dialogue' ? 'РЕПЛІКА' : 'СПЕЦІАЛЬНИЙ ЕПІЗОД';
    this.showPoster(entry);
    this.node('#library-caption').hidden = true;
    this.renderCards();
    if (play) void this.playSelected();
  }

  private async playSelected(): Promise<void> {
    const entry = this.selected;
    if (!entry) return;
    this.stopPlayback();
    const generation = this.generation;
    this.playing = true;
    this.paused = false;
    this.autoPaused = false;
    this.elapsedMs = 0;
    await this.options.audio.unlock();
    if (generation !== this.generation) return;
    if (markGalleryViewed(this.options.progress, entry.id)) this.options.onProgress();
    this.renderCards();
    this.node('#library-status').textContent = 'Натисніть на репліку, щоб показати її повністю.';
    this.node('#library-play').textContent = 'Ⅱ Пауза';
    this.node('#library-stage').classList.toggle('library-reduced', this.options.getSettings().reducedEffects);
    const caption = this.node('#library-caption');
    caption.hidden = false;
    const words = entry.quote ?? (entry.id === 'blackout_city' ? RESIDENT_LINES[0] : entry.description);
    this.writer.show(caption, words, { speed: this.options.getSettings().textSpeed });
    this.durationMs = readingDuration(words, this.options.getSettings().textSpeed);
    if (entry.quote && this.voiceFiles[entry.quote]) void this.options.audio.playVoice(this.voiceFiles[entry.quote]);
    if (entry.mediaId) {
      await this.ready;
      if(generation!==this.generation)return;
      const pending = this.player.play(entry.mediaId, () => {
        if (generation !== this.generation) return;
        this.showPoster(entry);
        this.node('#library-status').textContent = 'Сцену завершено. Репліка залишається для читання.';
      });
      if (this.paused) this.player.pause();
      const started = await pending;
      if (generation !== this.generation) return;
      if (started) {
        this.node('#library-placeholder').hidden = true;
        this.durationMs = Math.max(this.durationMs, this.player.durationMs + UI_BALANCE.galleryCaptionHoldMs);
        if (this.paused) this.player.pause();
      } else {
        this.renderProcedural(entry.effect ?? (entry.id === 'repair_crew' ? 'crew' : 'fallback'));
        this.node('#library-status').textContent = 'Файл недоступний — показано програмну заміну. Партія не змінюється.';
      }
    } else this.renderProcedural(entry.effect ?? 'dialogue');
  }

  private showPoster(entry: GalleryEntry): void {
    const placeholder = this.node('#library-placeholder');
    placeholder.hidden = false;
    placeholder.className = 'library-placeholder';
    placeholder.replaceChildren();
    if (entry.thumbnail) {
      const image = document.createElement('img'); image.src = entry.thumbnail; image.alt = '';
      image.style.cssText = 'width:100%;height:100%;object-fit:contain';
      image.onerror = () => { image.remove(); placeholder.textContent = 'ϟ'; };
      placeholder.append(image);
    } else placeholder.textContent = entry.quote ? '“' : 'ϟ';
  }

  private renderProcedural(effect: string): void {
    const placeholder = this.node('#library-placeholder');
    placeholder.hidden = false;
    placeholder.className = `library-placeholder library-procedural library-effect-${effect}`;
    placeholder.replaceChildren();
    const symbols = effect === 'forecast' ? ['ϟϟ', 'ϟϟ', '↻', 'ϟϟϟ'] : effect === 'clear-3' ? ['ϟ', 'ϟ', 'ϟ'] : effect === 'clear-2' ? ['ϟ', 'ϟ'] : effect === 'crew' ? ['🚐', 'ϟ', '🔧'] : [effect === 'dialogue' ? '“' : 'ϟ'];
    for (const [index, value] of symbols.entries()) {
      const symbol = document.createElement('span');
      symbol.textContent = value;
      symbol.style.setProperty('--symbol-index', String(index));
      placeholder.append(symbol);
    }
    this.options.audio.play(effect === 'clear-3' ? 'explosion' : effect.startsWith('clear') ? 'spark' : 'move');
  }

  update(deltaMs: number): void {
    if (this.active !== 'gallery' || !this.playing || this.paused || document.hidden) return;
    const step = Math.min(Math.max(deltaMs, 0), 250);
    this.elapsedMs += step;
    this.writer.update(step);
    this.node('#library-time').textContent = formatDuration(this.player.isPlaying ? this.player.playbackTimeMs : this.elapsedMs);
    if (this.elapsedMs >= this.durationMs && !this.writer.isTyping(this.node('#library-caption')) && !this.player.isPlaying) {
      this.playing = false;
      this.node('#library-play').textContent = '▶ Відтворити';
      this.node('#library-status').textContent = 'Можна повторити або обрати інший епізод.';
    }
  }

  pause(auto = true): void {
    if (!this.playing || this.paused) return;
    this.paused = true;
    this.autoPaused = auto;
    this.player.pause();
    this.options.audio.stopAll();
    this.node('#library-stage').classList.add('library-is-paused');
    this.node('#library-play').textContent = '▶ Продовжити';
  }

  resume(auto = true): void {
    if (!this.playing || !this.paused || auto && !this.autoPaused) return;
    this.paused = false;
    this.autoPaused = false;
    this.player.resume();
    this.node('#library-stage').classList.remove('library-is-paused');
    this.node('#library-play').textContent = 'Ⅱ Пауза';
  }

  private stopPlayback(): void {
    this.generation++;
    this.player.stop();
    this.options.audio.stopAll();
    this.writer.reset();
    this.playing = false; this.paused = false; this.autoPaused = false;
    this.node('#library-stage').classList.remove('library-is-paused');
    this.node('#library-placeholder').className = 'library-placeholder';
    this.node('#library-play').textContent = '▶ Відтворити';
    this.node('#library-time').textContent = '00:00';
  }

  stop(): void { this.stopPlayback(); this.active = null; }

  private close(): void { this.stop(); this.options.onClose(); }

  private renderRecords(): void {
    const focusedTab = (document.activeElement as HTMLElement | null)?.dataset.recordsTab;
    this.records.replaceChildren();
    const header = document.createElement('div'); header.className = 'library-header';
    header.innerHTML = '<div><div class="eyebrow">ОСОБИСТИЙ ЖУРНАЛ ЗМІН</div><h2 id="records-title">РЕКОРДИ<span>.</span></h2></div>';
    const close = document.createElement('button'); close.className = 'library-close'; close.textContent = '✕'; close.setAttribute('aria-label', 'Закрити рекорди'); close.onclick = () => this.close(); header.append(close);
    const note = document.createElement('p'); note.className = 'library-record-note'; note.textContent = 'Локальна історія цього браузера. Поточна партія залишається на паузі.';
    const totals = this.options.progress.totals;
    const summary = document.createElement('div'); summary.className = 'library-stat-summary';
    const summaryValues = [['ЗМІН', String(totals.games)], ['РЕКОРД', this.options.getSettings().best.toLocaleString('uk-UA')], ['МАКС. СЕРІЯ', String(totals.maxCombo)], ['ЧАС У ГРІ', formatDuration(totals.durationMs)]];
    for (const [label, value] of summaryValues) { const cell = document.createElement('div'); const name = document.createElement('span'); name.textContent = label; const number = document.createElement('b'); number.textContent = value; cell.append(name, number); summary.append(cell); }
    const tabs = document.createElement('div'); tabs.className = 'library-filters';
    for (const [tab, label] of [['best', 'Найкращі'], ['history', 'Історія']] as const) { const button = document.createElement('button'); button.textContent = label; button.dataset.recordsTab = tab; button.setAttribute('aria-pressed', String(this.recordsTab === tab)); button.onclick = () => { this.recordsTab = tab; this.renderRecords(); }; tabs.append(button); }
    const container = document.createElement('div'); container.className = 'library-record-table';
    const rows = this.recordsTab === 'best' ? getBestAttempts(this.options.progress, 10) : this.options.progress.attempts;
    if (!rows.length) {
      const empty = document.createElement('div'); empty.className = 'library-empty'; empty.textContent = this.options.getSettings().best > 0
        ? `Попередній рекорд ${this.options.getSettings().best.toLocaleString('uk-UA')} збережено. Детальна історія починається з цього оновлення.`
        : 'Ще немає завершених спроб. Зіграйте свою першу зміну — результат залишиться тут.';
      container.append(empty);
    } else {
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>#</th><th>ОЧКИ</th><th>РЯДИ</th><th>СЕРІЯ</th><th>ЧАС</th><th>ДАТА / ПІДСУМОК</th></tr></thead>';
      const body = document.createElement('tbody');
      for (const [index, attempt] of rows.entries()) body.append(this.attemptRow(attempt, index));
      table.append(body); container.append(table);
    }
    const footer = document.createElement('p'); footer.className = 'library-record-note'; footer.textContent = `Зберігаються останні ${UI_BALANCE.historyLimit} спроб. Загальна статистика накопичується окремо. Час пауз і сюжетних сцен не зараховується.`;
    this.records.append(header, note, summary, tabs, container, footer);
    if (focusedTab) this.records.querySelector<HTMLButtonElement>(`[data-records-tab="${focusedTab}"]`)?.focus({ preventScroll: true });
  }

  private attemptRow(attempt: Attempt, index: number): HTMLTableRowElement {
    const row = document.createElement('tr'); row.dataset.attemptId = attempt.id;
    const date = new Date(attempt.dateISO);
    let dateText = date.toLocaleString('uk-UA');
    try { dateText = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv' }).format(date); } catch { /* Older browsers can retain local formatting. */ }
    const status = attempt.outcome === 'restart' ? 'Нова зміна' : attempt.outcome === 'menu' ? 'На головну' : 'Завершено';
    for (const value of [String(index + 1), attempt.score.toLocaleString('uk-UA'), String(attempt.lines), `×${attempt.maxCombo}`, formatDuration(attempt.durationMs), `${dateText}\n${status}${attempt.mode === 'demo' ? ' · ДЕМО' : ''}`]) {
      const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
    }
    return row;
  }

  dispose(): void { this.stop(); this.player.dispose(); this.writer.dispose(); this.gallery.remove(); this.records.remove(); }
}
