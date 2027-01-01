import { fetchWithAuth } from "./state.js";
import { createPanel } from "./panels.js";
import { language, setLabel, setText, t } from "./i18n.js";

const PAGE_SIZE = 50;

export function setupHistory(store) {
  const panel = document.querySelector("#history-panel");
  const list = document.querySelector("#history-list");
  const empty = document.querySelector("#history-empty");
  const error = document.querySelector("#history-error");
  const more = document.querySelector("#history-more");
  const clear = document.querySelector("#history-clear");
  let plays = [];
  let request = 0;

  const controls = createPanel(panel, document.querySelector("#history-button"), () => load());

  async function load(before = null) {
    const current = ++request;
    error.hidden = true;
    try {
      const query = before ? `&before=${before}` : "";
      const response = await fetchWithAuth(`/api/history?limit=${PAGE_SIZE}${query}`);
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (current !== request) return;
      plays = before ? [...plays, ...page] : page;
      more.hidden = page.length < PAGE_SIZE;
      render();
    } catch {
      if (current === request) showError("Unable to load the history.");
    }
  }

  function showError(key) {
    setText(error, key);
    error.hidden = false;
  }

  function dayLabel(date) {
    const day = new Date(date).setHours(0, 0, 0, 0);
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - day) / 86400000);
    if (days === 0) return t("Today");
    if (days === 1) return t("Yesterday");
    return date.toLocaleDateString(language(), { weekday: "long", day: "numeric", month: "long" });
  }

  function render() {
    list.replaceChildren();
    empty.hidden = plays.length > 0;
    clear.hidden = plays.length === 0;
    let group = null;
    let currentDay = null;
    plays.forEach((play) => {
      const date = new Date(play.played_at * 1000);
      if (date.toDateString() !== currentDay) {
        currentDay = date.toDateString();
        const heading = document.createElement("h3");
        heading.textContent = dayLabel(date);
        group = document.createElement("ul");
        group.className = "history-day";
        list.append(heading, group);
      }
      group.append(createRow(play, date));
    });
  }

  function createRow(play, date) {
    const row = document.createElement("li");
    row.className = "history-item";
    const cover = document.createElement("img");
    cover.src = play.cover_url || "/favicon.svg";
    cover.alt = "";
    cover.loading = "lazy";
    cover.onerror = () => {
      cover.onerror = null;
      cover.src = "/favicon.svg";
    };
    const text = document.createElement("div");
    text.className = "history-item__text";
    const title = document.createElement("strong");
    title.textContent = play.title;
    const detail = document.createElement("span");
    const time = date.toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
    detail.textContent = `${time} · ${play.artist}`;
    text.append(title, detail);
    if (play.scrobbled) {
      const sent = document.createElement("span");
      setText(sent, "Sent to Last.fm");
      text.append(sent);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button";
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg>';
    setLabel(remove, "Delete {title} from the history", { title: play.title });
    remove.addEventListener("click", async () => {
      const response = await fetchWithAuth(`/api/history/${play.id}`, { method: "DELETE" }).catch(() => null);
      if (!response?.ok && response?.status !== 404) {
        showError("Unable to delete it. Try again.");
        return;
      }
      plays = plays.filter((item) => item.id !== play.id);
      render();
      panel.querySelector(".panel-close").focus({ preventScroll: true });
    });
    row.append(cover, text, remove);
    return row;
  }

  more.addEventListener("click", () => load(plays.at(-1)?.id));
  clear.addEventListener("click", async () => {
    if (!confirm(t("Delete the whole history? This cannot be undone."))) return;
    const response = await fetchWithAuth("/api/history", { method: "DELETE" }).catch(() => null);
    if (response?.ok) load();
    else showError("Unable to delete it. Try again.");
  });
  store.onState((_state, payload) => {
    if (payload?.event === "history" && controls.isOpen()) load();
  });
  window.addEventListener("vinylsync:language", () => controls.isOpen() && render());
  window.addEventListener("vinylsync:user_changed", () => {
    plays = [];
    render();
  });
}
