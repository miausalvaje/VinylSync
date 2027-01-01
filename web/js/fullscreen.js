import { setLabel } from "./i18n.js";

/** Full screen (F) and TV mode (T): big lyrics without controls, read from the sofa. */
export function setupFullscreen() {
  const button = document.querySelector("#tv-button");
  let wakeLock = null;
  let enteredFullscreen = false;

  async function keepAwake() {
    if (!document.body.classList.contains("tv") || wakeLock || !("wakeLock" in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
      if (!document.body.classList.contains("tv")) wakeLock.release();
    } catch {
      // Not allowed now (battery saver): the mode works without it.
    }
  }

  async function setTvMode(on) {
    document.body.classList.toggle("tv", on);
    button.setAttribute("aria-pressed", String(on));
    setLabel(button, on ? "Exit TV mode" : "TV mode");
    // The lyric lines changed size: let the view centre the active one again.
    window.dispatchEvent(new Event("resize"));
    if (on) {
      keepAwake();
      try {
        // iPhone has no full screen for pages; the big lyrics still apply.
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
        enteredFullscreen = Boolean(document.fullscreenElement);
      } catch {
        enteredFullscreen = false;
      }
    } else {
      wakeLock?.release();
      if (document.fullscreenElement) document.exitFullscreen();
      enteredFullscreen = false;
    }
  }

  button.addEventListener("click", () => setTvMode(!document.body.classList.contains("tv")));
  document.addEventListener("fullscreenchange", () => {
    // Esc leaves full screen without a key event.
    if (!document.fullscreenElement && enteredFullscreen) setTvMode(false);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") keepAwake();
  });
  document.addEventListener("keydown", (event) => {
    if (event.target.matches("input, select, textarea")) return;
    if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
    const key = event.key.toLowerCase();
    if (key === "t") button.click();
    if (key === "escape" && document.body.classList.contains("tv")) {
      // This Esc only leaves TV mode: app.js would also go back to the visualizer.
      event.stopImmediatePropagation();
      setTvMode(false);
    }
    if (key === "f") {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen?.();
    }
  });
}
