/** Make a non-button clickable element keyboard-activatable (Enter/Space). */
export function activate(node: HTMLElement, handler: (e: Event) => void) {
  let fn = handler;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(e); }
  };
  node.addEventListener("keydown", onKey);
  return {
    update(h: (e: Event) => void) { fn = h; },
    destroy() { node.removeEventListener("keydown", onKey); },
  };
}

export const reducedMotion =
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function dialogFocus(node: HTMLElement) {
  const previous = document.activeElement;
  const focusables = () => Array.from(node.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')).filter(el => el.getClientRects().length);
  queueMicrotask(() => (focusables()[0] || node).focus());
  function keydown(event: KeyboardEvent) {
    if (event.key !== "Tab") return;
    const elements = focusables(), first = elements[0], last = elements.at(-1);
    if (!first) { event.preventDefault(); node.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  node.addEventListener("keydown", keydown);
  return { destroy() {
    node.removeEventListener("keydown", keydown);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  } };
}
