import { fetchWithAuth, setAuthToken } from "./state.js";
import { audioCaptureManager } from "./audio-capture.js";
import { createPanel } from "./panels.js";
import { setupLastFm } from "./lastfm.js";
import { language, languagePreference, setLanguage, setText, t } from "./i18n.js";

export function setupSettings(store) {
  const panel = document.querySelector("#settings-panel");
  const button = document.querySelector("#settings-button");
  const lastFm = setupLastFm();
  const languageSelect = document.querySelector("#language-select");
  const sourceSelect = document.querySelector("#source-select");
  const micSelect = document.querySelector("#mic-select");
  const meter = document.querySelector("#level-meter");
  const thresholdMarker = document.querySelector("#threshold-marker");
  const settings = {};
  let saveTimer;
  let currentUser = null;
  // The meter shares the range of the threshold slider above it, so the mark lines up.
  const METER_MIN_DBFS = -90;
  const METER_MAX_DBFS = -5;
  const meterPercent = (dbfs) => {
    const ratio = (Number(dbfs) - METER_MIN_DBFS) / (METER_MAX_DBFS - METER_MIN_DBFS);
    return Math.max(0, Math.min(1, ratio)) * 100;
  };

  if (!panel || !button || !sourceSelect || !meter || !thresholdMarker) {
    return { open: () => {}, close: () => {} };
  }

  const { open, close } = createPanel(panel, button, () => {
    refreshMicrophoneDevices();
    lastFm.load();
  });

  // Check secure context
  if (window.isSecureContext === false) {
    const warning = document.querySelector("#secure-context-warning");
    if (warning) warning.hidden = false;
  }

  // Phones cannot share the audio of another app.
  if (window.isSecureContext && !navigator.mediaDevices?.getDisplayMedia) {
    document.querySelector("#display-option").hidden = true;
  }

  languageSelect.value = languagePreference();
  languageSelect.addEventListener("change", () => {
    setLanguage(languageSelect.value);
    // Device names and the user lists mix data and text: build them again.
    refreshMicrophoneDevices();
    loadSources();
    if (currentUser) updateUserUI(currentUser);
  });

  // Audio source mode radios
  const modeServer = document.querySelector("#mode-server");
  const modeMic = document.querySelector("#mode-mic");
  const modeDisplay = document.querySelector("#mode-display");
  const serverGroup = document.querySelector("#server-source-group");
  const micGroup = document.querySelector("#browser-mic-group");
  const displayGroup = document.querySelector("#browser-display-group");

  function setMode(mode) {
    if (serverGroup) serverGroup.hidden = mode !== "server";
    if (micGroup) micGroup.hidden = mode !== "mic";
    if (displayGroup) displayGroup.hidden = mode !== "display";

    if (mode === "server") {
      if (audioCaptureManager.isCapturing) {
        audioCaptureManager.stop();
      }
      if (sourceSelect.value) {
        save({ source_id: sourceSelect.value });
      }
    } else if (mode === "mic") {
      refreshMicrophoneDevices();
    }
  }

  modeServer?.addEventListener("change", () => modeServer.checked && setMode("server"));
  modeMic?.addEventListener("change", () => modeMic.checked && setMode("mic"));
  modeDisplay?.addEventListener("change", () => modeDisplay.checked && setMode("display"));

  async function refreshMicrophoneDevices() {
    if (!micSelect) return;
    const devices = await audioCaptureManager.getAudioInputDevices();
    micSelect.replaceChildren();
    if (!devices.length) {
      micSelect.add(new Option(t("Default microphone"), ""));
    } else {
      devices.forEach((dev, idx) => {
        micSelect.add(new Option(dev.label || t("Microphone {n}", { n: idx + 1 }), dev.deviceId));
      });
    }
  }

  // Browser capture buttons
  const startMicBtn = document.querySelector("#start-mic-btn");
  const stopMicBtn = document.querySelector("#stop-mic-btn");
  const startDisplayBtn = document.querySelector("#start-display-btn");
  const stopDisplayBtn = document.querySelector("#stop-display-btn");
  const takeoverBtn = document.querySelector("#takeover-btn");

  startMicBtn?.addEventListener("click", async () => {
    try {
      await audioCaptureManager.startMicrophone(micSelect?.value || null);
    } catch (err) {
      showSettingsError(err.message);
    }
  });

  stopMicBtn?.addEventListener("click", () => audioCaptureManager.stop());

  startDisplayBtn?.addEventListener("click", async () => {
    try {
      await audioCaptureManager.startDisplayAudio();
    } catch (err) {
      showSettingsError(err.message);
    }
  });

  stopDisplayBtn?.addEventListener("click", () => audioCaptureManager.stop());

  takeoverBtn?.addEventListener("click", () => audioCaptureManager.requestTakeover());

  // Capturer status handling
  function updateCapturerUI(capturer) {
    const hasCapturer = Boolean(capturer?.has_capturer);
    const capturerId = capturer?.capturer_id;
    const isMe = hasCapturer && capturerId === audioCaptureManager.clientId;

    const hudBanner = document.querySelector("#capturer-banner");
    const hudText = document.querySelector("#capturer-banner-text");
    const hudBtn = document.querySelector("#capturer-banner-btn");

    const statusBox = document.querySelector("#browser-capture-status");
    const statusText = document.querySelector("#capture-status-text");
    const takeoverButton = document.querySelector("#takeover-btn");

    if (isMe) {
      if (hudBanner) {
        hudBanner.hidden = false;
        setText(hudText, "Capturing from this browser");
        setText(hudBtn, "Stop");
        hudBtn.onclick = () => audioCaptureManager.stop();
      }
      if (statusBox) {
        statusBox.hidden = false;
        setText(statusText, "This browser is currently capturing audio");
        if (takeoverButton) takeoverButton.hidden = true;
      }
      if (stopMicBtn) stopMicBtn.hidden = audioCaptureManager.mode !== "mic";
      if (startMicBtn) startMicBtn.hidden = audioCaptureManager.mode === "mic";
      if (stopDisplayBtn) stopDisplayBtn.hidden = audioCaptureManager.mode !== "display";
      if (startDisplayBtn) startDisplayBtn.hidden = audioCaptureManager.mode === "display";
    } else if (hasCapturer) {
      if (hudBanner) {
        hudBanner.hidden = false;
        setText(hudText, "Another device is capturing audio");
        setText(hudBtn, "Take over");
        hudBtn.onclick = () => audioCaptureManager.requestTakeover();
      }
      if (statusBox) {
        statusBox.hidden = false;
        setText(statusText, "Another device is currently capturing audio");
        if (takeoverButton) {
          takeoverButton.hidden = false;
          takeoverButton.onclick = () => audioCaptureManager.requestTakeover();
        }
      }
      if (stopMicBtn) stopMicBtn.hidden = true;
      if (startMicBtn) startMicBtn.hidden = false;
      if (stopDisplayBtn) stopDisplayBtn.hidden = true;
      if (startDisplayBtn) startDisplayBtn.hidden = false;
    } else {
      if (hudBanner) hudBanner.hidden = true;
      if (statusBox) statusBox.hidden = true;
      if (stopMicBtn) stopMicBtn.hidden = true;
      if (startMicBtn) startMicBtn.hidden = false;
      if (stopDisplayBtn) stopDisplayBtn.hidden = true;
      if (startDisplayBtn) startDisplayBtn.hidden = false;
    }
  }

  store.onState((payload) => {
    updateCapturerUI(payload.capturer);
    const source = payload.source;
    if (source && source.source_id === "browser" && !modeMic?.checked && !modeDisplay?.checked) {
      // If server is using browser source, sync mode if not capturing locally
      if (audioCaptureManager.isCapturing) {
        if (audioCaptureManager.mode === "mic" && modeMic) modeMic.checked = true;
        if (audioCaptureManager.mode === "display" && modeDisplay) modeDisplay.checked = true;
      }
    }
  });

  audioCaptureManager.onStateChange((state, detail) => {
    if (state === "capturing") {
      updateCapturerUI({ has_capturer: true, capturer_id: audioCaptureManager.clientId });
    } else if (state === "idle") {
      updateCapturerUI({ has_capturer: false, capturer_id: null });
    } else if (state === "error") {
      showSettingsError(detail.message || "Capture error");
    }
  });

  function loadSources() {
    fetchWithAuth("/api/sources")
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Unable to load audio sources.")))
      .then((sources) => {
        sourceSelect.replaceChildren();
        const serverSources = sources.filter((s) => s.type !== "browser");
        if (!serverSources.length) {
          sourceSelect.add(new Option(t("No local server audio devices"), ""));
          sourceSelect.disabled = true;
          return;
        }
        serverSources.forEach((source) => {
          sourceSelect.add(new Option(
            `${source.name} (${t(source.type === "loopback" ? "system audio" : "line-in")})`,
            source.source_id,
          ));
        });
      })
      .catch((error) => showSettingsError(error.message));
  }

  function loadSettings() {
    fetchWithAuth("/api/settings")
      .then((response) => response.json())
      .then((payload) => {
        Object.assign(settings, payload);
        if (payload.source_id && payload.source_id !== "browser") {
          sourceSelect.value = payload.source_id;
          if (modeServer) modeServer.checked = true;
          setMode("server");
        } else if (payload.source_id === "browser") {
          if (modeMic) modeMic.checked = true;
          setMode("mic");
        }
        setValue("gain-slider", payload.gain_db, "gain-value", " dB");
        setValue("threshold-slider", payload.silence_enter_dbfs, "threshold-value", " dBFS");
        setValue("font-slider", payload.font_size, "font-value", "×");
        document.documentElement.style.setProperty("--lyrics-scale", payload.font_size ?? 1);
        updateOffsetDisplay();
        updateThresholdMarker(payload.silence_enter_dbfs);
      })
      .catch((error) => showSettingsError(error.message));
  }

  loadSources();
  loadSettings();

  sourceSelect.addEventListener("change", () => save({ source_id: sourceSelect.value }));
  bindSlider("gain-slider", "gain_db", "gain-value", " dB");
  bindSlider("threshold-slider", "silence_enter_dbfs", "threshold-value", " dBFS");
  bindSlider("font-slider", "font_size", "font-value", "×");
  document.querySelector("#offset-down").addEventListener("click", () => adjustOffset(-0.5));
  document.querySelector("#offset-up").addEventListener("click", () => adjustOffset(0.5));

  store.onSpectrum((payload) => {
    if (!panel.classList.contains("side-panel--open")) return;
    meter.style.setProperty("--level", `${meterPercent(payload.dbfs ?? METER_MIN_DBFS)}%`);
  });

  function bindSlider(id, key, output, suffix) {
    document.querySelector(`#${id}`).addEventListener("input", (event) => {
      const value = Number(event.target.value);
      settings[key] = value;
      document.querySelector(`#${output}`).textContent = `${value}${suffix}`;
      if (key === "silence_enter_dbfs") updateThresholdMarker(value);
      if (key === "font_size") document.documentElement.style.setProperty("--lyrics-scale", value);
      queueSave({ [key]: value });
    });
  }

  function setValue(id, value, output, suffix) {
    document.querySelector(`#${id}`).value = value;
    document.querySelector(`#${output}`).textContent = `${value}${suffix}`;
  }

  function adjustOffset(delta) {
    const value = Math.round((Number(settings.manual_offset_seconds || 0) + delta) * 10) / 10;
    settings.manual_offset_seconds = value;
    updateOffsetDisplay();
    save({ manual_offset_seconds: value });
  }

  function updateOffsetDisplay() {
    const offset = Number(settings.manual_offset_seconds || 0);
    document.querySelector("#offset-value").textContent =
      `${offset > 0 ? "+" : ""}${offset.toFixed(1).replace("-", "−")} s`;
  }

  function updateThresholdMarker(value) {
    thresholdMarker.style.left = `${meterPercent(value)}%`;
  }

  function queueSave(patch) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(patch), 250);
  }

  function save(patch) {
    Object.assign(settings, patch);
    fetchWithAuth("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch((error) => showSettingsError(error.message));
  }

  function showSettingsError(message) {
    const error = document.querySelector("#settings-error");
    if (error) {
      setText(error, message);
      error.hidden = false;
    }
  }

  // User session, users list, and invitations UI
  const userAccountSection = document.querySelector("#user-account-section");
  const loggedUserName = document.querySelector("#logged-user-name");
  const logoutBtn = document.querySelector("#logout-btn");
  const adminManagementArea = document.querySelector("#admin-management-area");
  const usersList = document.querySelector("#users-list");
  const createInviteBtn = document.querySelector("#create-invite-btn");
  const invitationsList = document.querySelector("#invitations-list");

  async function refreshUsers() {
    if (!adminManagementArea || adminManagementArea.hidden || !usersList) return;
    try {
      const res = await fetchWithAuth("/api/users");
      if (!res.ok) return;
      const users = await res.json();
      usersList.replaceChildren();
      if (!users.length) {
        const empty = document.createElement("p");
        empty.className = "settings-help";
        setText(empty, "No registered users found.");
        usersList.appendChild(empty);
        return;
      }
      users.forEach((u) => {
        const item = document.createElement("div");
        item.className = "user-item";

        const left = document.createElement("div");
        left.className = "user-info";

        const nameEl = document.createElement("div");
        nameEl.className = "user-item-name";
        nameEl.textContent = u.username;

        const roleEl = document.createElement("span");
        roleEl.className = `user-badge ${u.role === "admin" ? "user-badge--admin" : "user-badge--user"}`;
        roleEl.textContent = u.role;
        nameEl.appendChild(roleEl);

        const statusEl = document.createElement("span");
        statusEl.className = `user-badge ${u.is_blocked ? "user-badge--blocked" : "user-badge--active"}`;
        setText(statusEl, u.is_blocked ? "Blocked" : "Active");
        nameEl.appendChild(statusEl);

        left.appendChild(nameEl);

        const metaEl = document.createElement("div");
        metaEl.className = "user-item-meta";
        metaEl.textContent = u.created_at
          ? t("Created: {date}", { date: new Date(u.created_at).toLocaleDateString(language()) })
          : "";
        left.appendChild(metaEl);

        const right = document.createElement("div");
        right.className = "user-item-actions";

        // Admin accounts shouldn't be blocked or deleted via UI
        if (u.role !== "admin" && u.username !== currentUser?.username) {
          const blockBtn = document.createElement("button");
          blockBtn.type = "button";
          blockBtn.className = u.is_blocked ? "user-btn-unblock" : "user-btn-block";
          setText(blockBtn, u.is_blocked ? "Unblock" : "Block");
          blockBtn.onclick = async () => {
            const res = await fetchWithAuth(`/api/users/${encodeURIComponent(u.username)}/block`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ blocked: !u.is_blocked }),
            });
            if (res.ok) {
              refreshUsers();
            } else {
              const err = await res.json().catch(() => ({}));
              showSettingsError(err.detail || "Failed to update user status.");
            }
          };
          right.appendChild(blockBtn);

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "user-btn-del";
          setText(delBtn, "Delete");
          delBtn.onclick = async () => {
            if (!confirm(t('Are you sure you want to delete user "{name}"?', { name: u.username }))) return;
            const res = await fetchWithAuth(`/api/users/${encodeURIComponent(u.username)}`, {
              method: "DELETE",
            });
            if (res.ok) {
              refreshUsers();
            } else {
              const err = await res.json().catch(() => ({}));
              showSettingsError(err.detail || "Failed to delete user.");
            }
          };
          right.appendChild(delBtn);
        }

        item.appendChild(left);
        item.appendChild(right);
        usersList.appendChild(item);
      });
    } catch {
      // Ignore
    }
  }

  async function refreshInvitations() {
    if (!adminManagementArea || adminManagementArea.hidden || !invitationsList) return;
    try {
      const res = await fetchWithAuth("/api/invitations");
      if (!res.ok) return;
      const invites = await res.json();
      invitationsList.replaceChildren();
      if (!invites.length) {
        const empty = document.createElement("p");
        empty.className = "settings-help";
        setText(empty, "No active invitations. Click '+ Generate code' to create one.");
        invitationsList.appendChild(empty);
        return;
      }
      invites.forEach((inv) => {
        const item = document.createElement("div");
        item.className = "invite-item";

        const left = document.createElement("div");
        const codeEl = document.createElement("div");
        codeEl.className = "invite-item-code";
        codeEl.textContent = inv.code;
        const statusEl = document.createElement("div");
        statusEl.className = `invite-item-status ${inv.is_used ? "invite-item-status--used" : ""}`;
        setText(statusEl, inv.is_used ? "Used by {name}" : "Available", { name: inv.used_by });
        left.appendChild(codeEl);
        left.appendChild(statusEl);

        const right = document.createElement("div");
        right.className = "invite-item-actions";

        if (!inv.is_used) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "invite-btn-copy";
          setText(copyBtn, "Copy");
          copyBtn.onclick = () => {
            navigator.clipboard?.writeText(inv.code);
            setText(copyBtn, "Copied!");
            setTimeout(() => setText(copyBtn, "Copy"), 2000);
          };
          right.appendChild(copyBtn);

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "invite-btn-del";
          setText(delBtn, "×");
          delBtn.title = t("Delete invitation");
          delBtn.setAttribute("aria-label", delBtn.title);
          delBtn.onclick = async () => {
            await fetchWithAuth(`/api/invitations/${inv.code}`, { method: "DELETE" });
            refreshInvitations();
          };
          right.appendChild(delBtn);
        }

        item.appendChild(left);
        item.appendChild(right);
        invitationsList.appendChild(item);
      });
    } catch {
      // Ignore
    }
  }

  function updateUserUI(user) {
    currentUser = user;
    if (!userAccountSection) return;
    if (user) {
      userAccountSection.hidden = false;
      if (loggedUserName) {
        loggedUserName.textContent = `${user.username} (${user.role})`;
      }
      if (adminManagementArea) {
        adminManagementArea.hidden = user.role !== "admin";
        if (user.role === "admin") {
          refreshUsers();
          refreshInvitations();
        }
      }
    } else {
      userAccountSection.hidden = true;
    }
  }

  logoutBtn?.addEventListener("click", () => {
    setAuthToken("");
    updateUserUI(null);
    window.location.reload();
  });

  createInviteBtn?.addEventListener("click", async () => {
    try {
      const res = await fetchWithAuth("/api/invitations", { method: "POST" });
      if (res.ok) {
        refreshInvitations();
      }
    } catch (err) {
      showSettingsError(err.message);
    }
  });

  window.addEventListener("vinylsync:user_changed", (event) => {
    updateUserUI(event.detail);
    loadSources();
    loadSettings();
  });

  return { open, close };
}
