/** Side panels share one backdrop and only one is open at a time. */
const closers = new Set();

export function isPanelOpen() {
  return Boolean(document.querySelector(".side-panel--open"));
}

export function closePanels() {
  closers.forEach((close) => close());
}

export function createPanel(panel, button, onOpen = () => {}) {
  const backdrop = document.querySelector("#panel-backdrop");

  function open() {
    closePanels();
    panel.classList.add("side-panel--open");
    panel.setAttribute("aria-hidden", "false");
    panel.inert = false;
    backdrop?.classList.add("panel-backdrop--open");
    panel.querySelector(".panel-close")?.focus({ preventScroll: true });
    onOpen();
  }

  function close() {
    if (!panel.classList.contains("side-panel--open")) return;
    const hadFocus = panel.contains(document.activeElement);
    panel.classList.remove("side-panel--open");
    panel.setAttribute("aria-hidden", "true");
    panel.inert = true;
    backdrop?.classList.remove("panel-backdrop--open");
    if (hadFocus) button.focus({ preventScroll: true });
  }

  closers.add(close);
  button.addEventListener("click", () => {
    panel.classList.contains("side-panel--open") ? close() : open();
  });
  panel.querySelector(".panel-close")?.addEventListener("click", close);
  backdrop?.addEventListener("click", close);
  return { open, close, isOpen: () => panel.classList.contains("side-panel--open") };
}
