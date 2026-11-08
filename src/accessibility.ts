const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visible(element: HTMLElement | null): element is HTMLElement {
  return Boolean(element && !element.closest('[hidden], [inert]') && element.getClientRects().length);
}

/** Keep keyboard focus inside the active menu/pause/settings or full-screen scene. */
export function installFocusTrap(): () => void {
  let active: HTMLElement | null = null;
  let restore: HTMLElement | null = null;
  let changingFocus = false;
  const board = document.querySelector<HTMLElement>('#board-canvas');
  const oldBoardTabIndex = board?.getAttribute('tabindex') ?? null;
  if (board) board.tabIndex = 0;
  const background = [...document.querySelectorAll<HTMLElement>('.shell, #debug')];
  const oldInert = background.map(element => element.inert);

  function controls(dialog: HTMLElement): HTMLElement[] {
    return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  }

  function focusFirst(dialog: HTMLElement) {
    changingFocus = true;
    const target = controls(dialog)[0] ?? dialog;
    if (target === dialog && !dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
    target.focus({ preventScroll: true });
    changingFocus = false;
  }

  function sync() {
    const modal = document.querySelector<HTMLElement>('#modal-layer:not([hidden]) > section:not([hidden])');
    const scene = document.querySelector<HTMLElement>('#cutscene:not([hidden]):not(.suspended)');
    const next = visible(modal) ? modal : visible(scene) ? scene : null;
    if (next === active) return;
    if (!active && next) restore = document.activeElement as HTMLElement | null;
    active = next;
    background.forEach((element, index) => { element.inert = next ? true : oldInert[index]!; });
    if (next) {
      if (!next.contains(document.activeElement)) focusFirst(next);
    } else {
      const target = visible(restore) && restore !== document.body ? restore : board;
      restore = null;
      target?.focus({ preventScroll: true });
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Tab') return;
    sync();
    if (!active) return;
    const items = controls(active);
    if (!items.length) { event.preventDefault(); focusFirst(active); return; }
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey && index <= 0) {
      event.preventDefault(); items[items.length - 1]!.focus();
    } else if (!event.shiftKey && (index < 0 || index === items.length - 1)) {
      event.preventDefault(); items[0]!.focus();
    }
  }

  function focusin() {
    if (!changingFocus && active && !active.contains(document.activeElement)) focusFirst(active);
  }

  document.addEventListener('keydown', keydown, true);
  document.addEventListener('focusin', focusin);
  const observer = new MutationObserver(sync);
  observer.observe(document.querySelector('#app') ?? document.body, {
    subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'disabled'],
  });
  sync();
  return () => {
    observer.disconnect();
    document.removeEventListener('keydown', keydown, true);
    document.removeEventListener('focusin', focusin);
    background.forEach((element, index) => { element.inert = oldInert[index]!; });
    if (board) {
      if (oldBoardTabIndex === null) board.removeAttribute('tabindex');
      else board.setAttribute('tabindex', oldBoardTabIndex);
    }
    active = null;
  };
}
