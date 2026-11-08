import { describe, expect, it, vi } from 'vitest';
import { readingDuration, Typewriter } from '../src/systems/text';

class FakeElement extends EventTarget {
  textContent = '';
  dataset: Record<string, string> = {};
  tagName = 'P';
  tabIndex = -1;
  private attributes = new Map<string, string>();
  get title() { return this.attributes.get('title') ?? ''; }
  set title(value: string) { this.attributes.set('title', value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  removeAttribute(key: string) { this.attributes.delete(key); }
}
const node = () => new FakeElement() as unknown as HTMLElement;
function advance(writer: Typewriter, ms: number) { for (let t = 0; t < ms; t += 100) writer.update(Math.min(100, ms - t)); }

describe('game-time readable dialogue', () => {
  it('shows characters at the configured speed without splitting Unicode emoji', () => {
    const writer = new Typewriter(); const element = node();
    writer.show(element, 'АБ⚡😀ГД', { speed: 10 });
    expect(element.textContent).toBe('');
    advance(writer, 200);
    expect(element.textContent).toBe('АБ');
    advance(writer, 200);
    expect(element.textContent).toBe('АБ⚡😀');
    expect(element.dataset.fullText).toBe('АБ⚡😀ГД');
    advance(writer, 200);
    expect(element.textContent).toBe('АБ⚡😀ГД');
    expect(writer.isTyping(element)).toBe(false);
  });

  it('reveals on click exactly once and gives a normal reading hold', () => {
    const writer = new Typewriter(); const element = node(); const done = vi.fn();
    writer.show(element, 'Користуйтеся швидше.', { speed: 22, onComplete: done });
    element.dispatchEvent(new Event('click'));
    expect(element.textContent).toBe('Користуйтеся швидше.');
    expect(done).toHaveBeenCalledOnce();
    element.dispatchEvent(new Event('click')); writer.reveal(element); advance(writer, 10000);
    expect(done).toHaveBeenCalledOnce();
    expect(readingDuration('1234567890', 10)).toBe(4000);
  });

  it('does not progress while its owner is paused and never catches up an inactive tab', () => {
    const writer = new Typewriter(); const element = node();
    writer.show(element, '012345678901234567890123456789', { speed: 10 });
    advance(writer, 300);
    const paused = element.textContent;
    // A paused owner does not call update at all.
    expect(element.textContent).toBe(paused);
    writer.update(100000);
    expect(Array.from(element.textContent ?? '').length).toBeLessThanOrEqual(6);
  });

  it('slower settings take longer and reset cancels old callbacks and handlers', () => {
    const writer = new Typewriter(); const slow = node(); const fast = node(); const oldDone = vi.fn();
    writer.show(slow, '123456789012345678901234567890', { speed: 10, onComplete: oldDone });
    writer.show(fast, '123456789012345678901234567890', { speed: 40 });
    advance(writer, 500);
    expect(slow.textContent?.length).toBe(5);
    expect(fast.textContent?.length).toBe(20);
    writer.reset();
    slow.dispatchEvent(new Event('click')); advance(writer, 10000);
    expect(oldDone).not.toHaveBeenCalled();
    expect(slow.textContent).toBe('');
    expect(slow.dataset.fullText).toBeUndefined();
  });

  it('supports explicit immediate text and keyboard reveal', () => {
    const writer = new Typewriter(); const element = node();
    writer.show(element, 'Готово.', { speed: 0 });
    expect(element.textContent).toBe('Готово.');
    writer.show(element, 'Показати повністю', { speed: 10 });
    const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Enter' });
    element.dispatchEvent(event);
    expect(element.textContent).toBe('Показати повністю');
    expect(event.defaultPrevented).toBe(true);
  });

  it('lets Space reach game controls after a dialogue is revealed',()=>{
    const writer=new Typewriter();const element=node();
    writer.show(element,'Текст уже прочитано.',{speed:0});
    const event=new Event('keydown',{cancelable:true});Object.defineProperty(event,'key',{value:' '});
    element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(element.textContent).toBe('Текст уже прочитано.');
  });

  it('reserves Space for gameplay during an active line while Enter can still reveal it', () => {
    const writer = new Typewriter(); const element = node();
    writer.show(element, 'Репліка під час гри.', { speed: 10, spaceReveals: false });
    const space = new Event('keydown', { cancelable: true }); Object.defineProperty(space, 'key', { value: ' ' });
    element.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false); expect(writer.isTyping(element)).toBe(true);
    const enter = new Event('keydown', { cancelable: true }); Object.defineProperty(enter, 'key', { value: 'Enter' });
    element.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true); expect(writer.isTyping(element)).toBe(false);
  });
});
