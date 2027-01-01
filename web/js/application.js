import { closePanels, isPanelOpen } from "./panels.js";
import { setText } from "./i18n.js";

/** Installing the page, or the controls of the Android app when it runs inside it. */
export function setupApplication() {
  const section = document.querySelector("#app-section");
  const version = document.querySelector("#app-version");
  const install = document.querySelector("#install-btn");
  const native = window.VinylSyncApp;

  if (native) {
    // Android's back button: close what is open and say whether there was anything.
    window.vinylSyncBack = () => {
      const dialog = document.querySelector("dialog[open]:not(#auth-dialog)");
      if (dialog) dialog.close();
      else if (isPanelOpen()) closePanels();
      else if (document.body.classList.contains("tv")) document.querySelector("#tv-button").click();
      else return false;
      return true;
    };
    section.hidden = false;
    version.hidden = false;
    setText(version, "Installed version: {version}", { version: native.version() });
    const update = document.querySelector("#update-btn");
    const server = document.querySelector("#server-btn");
    update.hidden = false;
    server.hidden = false;
    update.addEventListener("click", () => native.checkForUpdates());
    server.addEventListener("click", () => native.changeServer());
    return;
  }

  let prompt = null;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event;
    section.hidden = false;
    install.hidden = false;
  });
  install.addEventListener("click", async () => {
    await prompt?.prompt();
  });
  window.addEventListener("appinstalled", () => {
    section.hidden = true;
  });
}
