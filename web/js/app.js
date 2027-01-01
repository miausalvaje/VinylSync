import { stateStore, fetchWithAuth, getAuthToken, setAuthToken } from "./state.js";
import { startVisualizer } from "./visualizer.js";
import { setupLyricsSync } from "./lyrics-sync.js";
import { setupTrackProgress } from "./progress.js";
import { setupBackground } from "./background.js";
import { setupFullscreen } from "./fullscreen.js";
import { setupSettings } from "./settings.js";
import { setupManualSearch } from "./manual-search.js";
import { setupHistory } from "./history.js";
import { setupApplication } from "./application.js";
import { closePanels, isPanelOpen } from "./panels.js";
import { setPlainText, setText, translateDocument } from "./i18n.js";

translateDocument();

const visualizerView = document.querySelector("#visualizer-view");
const lyricsView = document.querySelector("#lyrics-view");
const stateLabel = document.querySelector("#state-label");
const stateTitle = document.querySelector("#state-title");
const chooseSource = document.querySelector("#choose-source-btn");
const authDialog = document.querySelector("#auth-dialog");
const tabLoginBtn = document.querySelector("#tab-login-btn");
const tabRegisterBtn = document.querySelector("#tab-register-btn");
const loginForm = document.querySelector("#login-form");
const registerForm = document.querySelector("#register-form");
const loginError = document.querySelector("#login-error");
const registerError = document.querySelector("#register-error");
let forcedView = false;

const STATE_COPY = {
  no_source: ["No audio source", "Pick where the turntable sound comes from."],
  listening: ["Listening…", "Drop the needle and the lyrics will follow."],
  identifying: ["Identifying track…", "This takes a few seconds."],
  playing: ["Track identified", ""],
  idle: ["Paused", "Waiting for the next track."],
  error: ["Something went wrong", "Server error"],
};

function setView(name, manual = false) {
  if (manual) forcedView = true;
  if (!manual && forcedView) return;
  const lyrics = name === "lyrics";
  visualizerView.classList.toggle("view--active", !lyrics);
  lyricsView.classList.toggle("view--active", lyrics);
  lyricsView.setAttribute("aria-hidden", String(!lyrics));
  lyricsView.inert = !lyrics;
}

function openAuthDialog() {
  if (authDialog && !authDialog.open) {
    authDialog.showModal();
  }
}

window.addEventListener("vinylsync:auth_required", openAuthDialog);

tabLoginBtn?.addEventListener("click", () => {
  tabLoginBtn.classList.add("auth-tab--active");
  tabRegisterBtn.classList.remove("auth-tab--active");
  loginForm.hidden = false;
  registerForm.hidden = true;
  loginForm.style.display = "flex";
  registerForm.style.display = "none";
  if (loginError) loginError.hidden = true;
  if (registerError) registerError.hidden = true;
});

tabRegisterBtn?.addEventListener("click", () => {
  tabRegisterBtn.classList.add("auth-tab--active");
  tabLoginBtn.classList.remove("auth-tab--active");
  registerForm.hidden = false;
  loginForm.hidden = true;
  registerForm.style.display = "flex";
  loginForm.style.display = "none";
  if (loginError) loginError.hidden = true;
  if (registerError) registerError.hidden = true;
});

loginForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = document.querySelector("#login-username-input")?.value.trim() || "";
  const password = document.querySelector("#login-password-input")?.value || "";

  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    if (response.ok && data.token) {
      setAuthToken(data.token);
      if (loginError) loginError.hidden = true;
      loginForm.reset();
      authDialog?.close();
      stateStore.reconnect();
      window.dispatchEvent(new CustomEvent("vinylsync:user_changed", { detail: data.user }));
    } else {
      if (loginError) {
        loginError.hidden = false;
        setText(loginError, data.detail || "Invalid credentials.");
      }
    }
  } catch {
    if (loginError) {
      loginError.hidden = false;
      setText(loginError, "Unable to connect to server.");
    }
  }
});

registerForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const invite_code = document.querySelector("#register-invite-input")?.value.trim() || "";
  const username = document.querySelector("#register-username-input")?.value.trim() || "";
  const password = document.querySelector("#register-password-input")?.value || "";

  try {
    const response = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invite_code, username, password }),
    });
    const data = await response.json();
    if (response.ok && data.token) {
      setAuthToken(data.token);
      if (registerError) registerError.hidden = true;
      registerForm.reset();
      loginForm.reset();
      authDialog?.close();
      stateStore.reconnect();
      window.dispatchEvent(new CustomEvent("vinylsync:user_changed", { detail: data.user }));
    } else {
      if (registerError) {
        registerError.hidden = false;
        setText(registerError, data.detail || "Registration failed.");
      }
    }
  } catch {
    if (registerError) {
      registerError.hidden = false;
      setText(registerError, "Unable to connect to server.");
    }
  }
});

// Check if authentication is required or if token needs validation on load
fetch("/api/health")
  .then((r) => r.json())
  .then(async (data) => {
    if (data.auth_required) {
      const token = getAuthToken();
      if (!token) {
        openAuthDialog();
        return;
      }
      const meRes = await fetchWithAuth("/api/auth/me");
      if (meRes.ok) {
        const meData = await meRes.json();
        if (meData.user) {
          window.dispatchEvent(new CustomEvent("vinylsync:user_changed", { detail: meData.user }));
        }
        stateStore.connect();
      } else {
        openAuthDialog();
      }
    } else {
      stateStore.connect();
    }
  })
  .catch(() => {
    stateStore.connect();
  });

stateStore.onState((payload) => {
  const state = payload.state || "idle";
  const [title, detail] = STATE_COPY[state] || STATE_COPY.idle;
  setText(stateTitle, title);
  setText(stateLabel, state === "error" && payload.message ? payload.message : detail);
  chooseSource.hidden = state !== "no_source";
  document.body.dataset.state = state;
  const track = payload.track;
  const trackTitle = document.querySelector("#track-title");
  if (track) setPlainText(trackTitle, track.title);
  else setText(trackTitle, "Waiting for track");
  setPlainText(document.querySelector("#track-artist"), track?.artist || "");
  const locked = Boolean(track?.locked);
  document.querySelector("#track-lock").hidden = !locked;
  document.querySelector("#unlock-track").hidden = !locked;
  if (state === "playing") setView("lyrics");
  if (state === "idle" || state === "listening" || state === "no_source") setView("visualizer");
});

startVisualizer(stateStore);
setupLyricsSync(stateStore);
setupTrackProgress(stateStore);
setupBackground(stateStore);
setupFullscreen();
setupSettings(stateStore);
setupManualSearch(stateStore);
setupHistory(stateStore);
setupApplication();

chooseSource.addEventListener("click", () => document.querySelector("#settings-button").click());

document.querySelector("#unlock-track").addEventListener("click", async () => {
  await fetchWithAuth("/api/track/unlock", { method: "POST" });
});

let inactivityTimer;
function resetInactivity() {
  document.body.classList.remove("ui-idle");
  clearTimeout(inactivityTimer);
  const dialogOpen = document.querySelector("#search-dialog")?.open;
  const authOpen = authDialog?.open;
  if (isPanelOpen() || dialogOpen || authOpen) return;
  inactivityTimer = setTimeout(() => document.body.classList.add("ui-idle"), 3000);
}
["mousemove", "keydown", "touchstart"].forEach((eventName) => {
  document.addEventListener(eventName, resetInactivity, { passive: true });
});
resetInactivity();

document.addEventListener("keydown", (event) => {
  if (event.target.matches("input, select, textarea")) return;
  // Leave browser shortcuts (Ctrl+S, Ctrl+F…) and open dialogs alone.
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
  if (event.key.toLowerCase() === "v") setView(lyricsView.classList.contains("view--active") ? "visualizer" : "lyrics", true);
  if (event.key.toLowerCase() === "s") {
    document.querySelector("#settings-button")?.click();
  }
  if (event.key.toLowerCase() === "h") document.querySelector("#history-button").click();
  if (event.key.toLowerCase() === "m") document.querySelector("#manual-search-button").click();
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    document.querySelector(event.key === "ArrowLeft" ? "#offset-down" : "#offset-up").click();
  }
  if (event.key === "Escape") {
    if (isPanelOpen()) {
      closePanels();
      return;
    }
    forcedView = false;
    setView("visualizer");
  }
});
