import { UI_BALANCE } from '../game/config';

interface TextOptions { speed?: number; onComplete?: () => void; spaceReveals?: boolean }
interface Entry {
  characters: string[];
  visible: number;
  remainder: number;
  speed: number;
  onComplete?: () => void;
  completed: boolean;
  click: EventListener;
  key: EventListener;
  oldTitle: string | null;
  oldRole: string | null;
  oldTabIndex: string | null;
  oldAriaLabel: string | null;
}

export function readingDuration(text: string, speed: number = UI_BALANCE.textSpeedDefault): number {
  if (!Number.isFinite(speed)) speed = UI_BALANCE.textSpeedDefault;
  const characters = Array.from(text).length;
  const writeMs = speed > 0 ? characters / Math.max(UI_BALANCE.textSpeedMin, speed) * 1000 : 0;
  return Math.ceil(writeMs + Math.max(UI_BALANCE.textReadHoldMs, characters / UI_BALANCE.textReadCharsPerSecond * 1000));
}

/** A game-time typewriter. No independent timers survive pause, restart or disposal. */
export class Typewriter {
  private entries = new Map<HTMLElement, Entry>();

  show(element: HTMLElement, text: string, options: TextOptions = {}): void {
    this.clear(element);
    const speed = Number.isFinite(options.speed) ? options.speed! : UI_BALANCE.textSpeedDefault;
    const entry: Entry = {
      characters: Array.from(text), visible: 0, remainder: 0,
      speed: speed <= 0 ? 0 : Math.max(UI_BALANCE.textSpeedMin, Math.min(UI_BALANCE.textSpeedMax, speed)),
      onComplete: options.onComplete, completed: false,
      oldTitle: element.getAttribute('title'), oldRole: element.getAttribute('role'),
      oldTabIndex: element.getAttribute('tabindex'), oldAriaLabel: element.getAttribute('aria-label'),
      click: event => { if (this.isTyping(element)) { event.stopPropagation(); this.reveal(element); } },
      key: event => {
        const keyboard = event as KeyboardEvent;
        if (this.isTyping(element) && (keyboard.key === 'Enter' || keyboard.key === ' ' && options.spaceReveals !== false)) {
          event.preventDefault(); event.stopPropagation();
          this.reveal(element);
        }
      },
    };
    this.entries.set(element, entry);
    element.dataset.fullText = text;
    element.dataset.typing = 'true';
    element.textContent = '';
    element.title = 'Натисніть, щоб показати весь текст';
    element.setAttribute('aria-label', text);
    if (!['BUTTON', 'INPUT', 'A'].includes(element.tagName)) {
      element.tabIndex = 0;
      element.setAttribute('role', 'button');
    }
    element.addEventListener('click', entry.click);
    element.addEventListener('keydown', entry.key);
    if (!entry.speed || !entry.characters.length) this.reveal(element);
  }

  update(deltaMs: number): void {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return;
    for (const [element, entry] of this.entries) {
      if (entry.completed) continue;
      entry.remainder += Math.min(deltaMs, 250) * entry.speed / 1000;
      const advance = Math.floor(entry.remainder);
      if (!advance) continue;
      entry.remainder -= advance;
      entry.visible = Math.min(entry.characters.length, entry.visible + advance);
      element.textContent = entry.characters.slice(0, entry.visible).join('');
      if (entry.visible === entry.characters.length) this.complete(element, entry);
    }
  }

  isTyping(element: HTMLElement): boolean { return this.entries.has(element) && !this.entries.get(element)!.completed; }

  reveal(element?: HTMLElement): boolean {
    if (!element) { const any = [...this.entries.values()].some(entry => !entry.completed); this.completeAll(); return any; }
    const entry = this.entries.get(element);
    if (!entry || entry.completed) return false;
    entry.visible = entry.characters.length;
    element.textContent = entry.characters.join('');
    this.complete(element, entry);
    return true;
  }

  completeAll(): void { for (const element of this.entries.keys()) this.reveal(element); }

  private complete(element: HTMLElement, entry: Entry): void {
    if (entry.completed) return;
    entry.completed = true;
    element.dataset.typing = 'false';
    element.title = 'Текст показано повністю';
    entry.onComplete?.();
  }

  clear(element: HTMLElement): void {
    const entry = this.entries.get(element);
    if (!entry) return;
    element.removeEventListener('click', entry.click);
    element.removeEventListener('keydown', entry.key);
    for (const [key, value] of [['title', entry.oldTitle], ['role', entry.oldRole], ['tabindex', entry.oldTabIndex], ['aria-label', entry.oldAriaLabel]] as const) {
      if (value === null) element.removeAttribute(key); else element.setAttribute(key, value);
    }
    delete element.dataset.fullText;
    delete element.dataset.typing;
    element.textContent = '';
    this.entries.delete(element);
  }

  reset(): void { for (const element of [...this.entries.keys()]) this.clear(element); }
  dispose(): void { this.reset(); }
}
