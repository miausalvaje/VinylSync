import { fetchWithAuth } from "./state.js";
import { setText } from "./i18n.js";

/** Last.fm connection, shown only when the server has API credentials. */
export function setupLastFm() {
  const section = document.querySelector("#lastfm-section");
  const status = document.querySelector("#lastfm-status");
  const connect = document.querySelector("#lastfm-connect");
  const steps = document.querySelector("#lastfm-steps");
  const link = document.querySelector("#lastfm-link");
  const done = document.querySelector("#lastfm-done");
  const disconnect = document.querySelector("#lastfm-disconnect");
  const error = document.querySelector("#lastfm-error");

  function show({ configured, username }) {
    section.hidden = !configured;
    steps.hidden = true;
    error.hidden = true;
    connect.hidden = Boolean(username);
    disconnect.hidden = !username;
    if (username) setText(status, "Connected as {name}", { name: username });
    else setText(status, "Send the songs you play to your Last.fm profile.");
  }

  async function call(path, method) {
    error.hidden = true;
    try {
      const response = await fetchWithAuth(path, { method });
      const data = await response.json();
      if (response.ok) return data;
      setText(error, data.detail || "Server error");
    } catch {
      setText(error, "Unable to connect to server.");
    }
    error.hidden = false;
    return null;
  }

  async function load() {
    try {
      const response = await fetchWithAuth("/api/lastfm");
      if (response.ok) show(await response.json());
    } catch {
      // Optional feature: stay hidden.
    }
  }

  connect.addEventListener("click", async () => {
    const data = await call("/api/lastfm/connect", "POST");
    if (!data) return;
    link.href = data.url;
    connect.hidden = true;
    steps.hidden = false;
  });
  done.addEventListener("click", async () => {
    const data = await call("/api/lastfm/complete", "POST");
    if (data) show(data);
  });
  disconnect.addEventListener("click", async () => {
    const data = await call("/api/lastfm", "DELETE");
    if (data) show(data);
  });
  window.addEventListener("vinylsync:user_changed", load);
  return { load };
}
