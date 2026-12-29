import {
  addSpeaker,
  appendFinalEvent,
  beginSocketGeneration,
  createMeeting,
  defaultMeetingTitle,
  editLine,
  ensureSpeakerSlots,
  formatTimestamp,
  formatTranscript,
  interimFromEvent,
  reassignLine,
  removeSpeaker,
  renameSpeaker,
  setAttribution,
  speakerById,
  speakerColor,
  speakerName,
  speakingSpeakerId,
  transcriptFilename,
} from "./meeting.js";
import {
  clearApiKey,
  clearCurrentMeeting,
  loadCurrentMeeting,
  loadSettings,
  saveCurrentMeeting,
  saveSettings,
} from "./storage.js";
import { MicCapture } from "./audio.js";
import { LiveSttSession } from "./stt.js";
import { connectDrive, driveConfigured, driveTokenValid, saveTranscriptFiles } from "./drive.js";

const els = {
  title: document.getElementById("meeting-title"),
  status: document.getElementById("status"),
  banner: document.getElementById("banner"),
  speakers: document.getElementById("speakers"),
  transcript: document.getElementById("transcript"),
  interim: document.getElementById("interim"),
  start: document.getElementById("btn-start"),
  pause: document.getElementById("btn-pause"),
  stop: document.getElementById("btn-stop"),
  download: document.getElementById("btn-download"),
  settingsBtn: document.getElementById("btn-settings"),
  addSpeaker: document.getElementById("btn-add-speaker"),
  auto: document.getElementById("btn-auto"),
  settings: document.getElementById("settings"),
  recover: document.getElementById("recover"),
  clock: document.getElementById("clock"),
};

const state = {
  settings: loadSettings(),
  meeting: createMeeting({ title: defaultMeetingTitle() }),
  interim: null,
  session: null,
  mic: null,
  recordingStartedAt: 0,
  pausedAccumMs: 0,
  pauseStartedAt: 0,
  socketOffsetMs: 0,
  localTimer: null,
  driveTimer: null,
  clockTimer: null,
  driveStatus: "",
  speakingId: null,
  lastSpeechAt: 0,
  editingSpeakerId: null,
  speakTimer: null,
};

init();

function init() {
  const params = new URLSearchParams(location.search);
  if (params.get("demo") === "1") {
    state.settings.demoMode = true;
    saveSettings(state.settings);
  }
  bindUi();
  maybeRecover();
  render();
  fillSettingsForm();
  window.meetingScribe = {
    getState: () => state,
    startDemo: () => startMeeting(),
  };
}

function bindUi() {
  els.start.addEventListener("click", () => startMeeting());
  els.pause.addEventListener("click", () => togglePause());
  els.stop.addEventListener("click", () => stopMeeting());
  els.download.addEventListener("click", () => downloadTranscript());
  els.settingsBtn.addEventListener("click", () => openSettings(true));
  document.getElementById("btn-close-settings").addEventListener("click", () => openSettings(false));
  document.getElementById("settings-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveSettingsFromForm();
  });
  document.getElementById("btn-clear-key").addEventListener("click", () => {
    clearApiKey();
    state.settings = loadSettings();
    fillSettingsForm();
    setBanner("API key removed from this browser.");
  });
  document.getElementById("btn-connect-drive").addEventListener("click", () => connectDriveFromUi());
  document.getElementById("btn-recover").addEventListener("click", () => recoverMeeting());
  document.getElementById("btn-discard").addEventListener("click", () => discardRecovery());
  els.addSpeaker.addEventListener("click", () => {
    addSpeaker(state.meeting);
    persistLocal();
    render();
  });
  els.auto.addEventListener("click", () => {
    setAttribution(state.meeting, "auto");
    render();
  });
  els.title.addEventListener("input", () => {
    state.meeting.title = els.title.value;
    persistLocal();
  });
  document.addEventListener("keydown", onKey);
  window.addEventListener("pagehide", () => persistLocal());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      persistLocal();
      autosaveDrive();
    }
  });
}

function maybeRecover() {
  const saved = loadCurrentMeeting();
  if (!saved?.meeting) return;
  const meeting = saved.meeting;
  if (meeting.status === "recording" || meeting.status === "paused" || (meeting.lines?.length && meeting.status !== "idle")) {
    els.recover.hidden = false;
    els.recover.dataset.savedAt = String(saved.savedAt || "");
    document.getElementById("recover-text").textContent =
      `A meeting from this browser was saved locally (${meeting.title || "Untitled"}, ${meeting.lines.length} lines). Recover it?`;
  }
}

function recoverMeeting() {
  const saved = loadCurrentMeeting();
  if (!saved?.meeting) return;
  state.meeting = ensureSpeakerSlots(saved.meeting);
  state.meeting.status = "paused";
  els.recover.hidden = true;
  setBanner("Recovered the locally saved meeting. Press Start to continue listening.");
  render();
}

function discardRecovery() {
  clearCurrentMeeting();
  els.recover.hidden = true;
}

async function startMeeting() {
  if (state.meeting.status === "recording") return;
  if (!state.settings.demoMode && !state.settings.apiKey) {
    openSettings(true);
    setBanner("Enter your xAI API key in Settings, then press Start.");
    return;
  }
  try {
    if (state.meeting.status === "idle" || state.meeting.status === "stopped") {
      const title = els.title.value.trim() || defaultMeetingTitle();
      state.meeting = createMeeting({ title });
      state.meeting.startedAt = Date.now();
      state.pausedAccumMs = 0;
      els.recover.hidden = true;
    }
    if (state.meeting.status === "paused" && state.pauseStartedAt) {
      state.pausedAccumMs += Date.now() - state.pauseStartedAt;
      state.pauseStartedAt = 0;
    }
    const resuming = state.meeting.status === "paused" && state.session;
    state.meeting.status = "recording";
    state.meeting.title = els.title.value.trim() || state.meeting.title;
    if (!state.meeting.startedAt) state.meeting.startedAt = Date.now();

    if (resuming) {
      state.mic?.setMuted(false);
      startTimers();
      persistLocal();
      render();
      return;
    }

    beginSocketGeneration(state.meeting, { reconnected: state.meeting.socketGeneration > 0 });
    state.socketOffsetMs = elapsedMs();

    if (!state.settings.demoMode) {
      state.mic = new MicCapture({
        onChunk: (chunk) => state.session?.sendAudio(chunk),
        onError: (err) => setBanner(err.message || "Microphone error"),
      });
      await state.mic.start();
    }

    if (state.settings.demoMode || driveConfigured(state.settings)) {
      connectDrive(state.settings, { interactive: true }).catch(() => {
        setBanner("Listening started. Connect Google Drive in Settings to autosave there.");
      });
    }

    state.session = new LiveSttSession({
      apiKey: state.settings.apiKey,
      language: state.settings.language || "en",
      mock: state.settings.demoMode,
      onEvent: onSttEvent,
      onStatus: onSttStatus,
    });
    await state.session.start();
    startTimers();
    persistLocal();
    render();
  } catch (err) {
    state.meeting.status = "paused";
    setBanner(err.message || "Could not start listening.");
    await cleanupCapture();
    render();
  }
}

async function togglePause() {
  if (state.meeting.status === "recording") {
    state.meeting.status = "paused";
    state.pauseStartedAt = Date.now();
    state.mic?.setMuted(true);
    state.session?.finalize();
    persistLocal();
    autosaveDrive();
    render();
    return;
  }
  if (state.meeting.status === "paused") await startMeeting();
}

async function stopMeeting() {
  if (state.meeting.status === "idle") return;
  state.meeting.status = "stopped";
  state.meeting.endedAt = Date.now();
  state.interim = null;
  state.speakingId = null;
  state.lastSpeechAt = 0;
  await state.session?.stop();
  await cleanupCapture();
  stopTimers();
  persistLocal();
  await autosaveDrive(true);
  render();
}

async function cleanupCapture() {
  await state.mic?.stop();
  state.mic = null;
}

function onSttStatus(status, detail) {
  const labels = {
    connecting: "Connecting…",
    waiting: "Waiting for speech service…",
    listening: "Listening",
    reconnecting: "Reconnecting…",
    reconnected: "Listening",
    stopped: "Stopped",
    error: "Connection problem",
  };
  els.status.textContent = labels[status] || status;
  if (status === "reconnecting") setBanner("Speech connection dropped. Reconnecting…");
  if (status === "reconnected") {
    beginSocketGeneration(state.meeting, { reconnected: true });
    state.socketOffsetMs = elapsedMs();
    setBanner(state.meeting.reconnectNote);
  }
  if (status === "error" && detail) setBanner(detail);
  if (status === "listening") setBanner(state.settings.demoMode ? "Demo mode: sample conversation, no microphone or API key." : "");
}

function onSttEvent(event, { reconnected } = {}) {
  if (state.meeting.status !== "recording" && event.type !== "transcript.done") return;
  if (event.type === "transcript.partial") {
    const reconnectedNow = Boolean(reconnected || state.meeting.reconnectNote);
    if (event.is_final) {
      const added = appendFinalEvent(state.meeting, event, {
        socketOffsetMs: state.socketOffsetMs,
        reconnected: reconnectedNow,
      });
      state.interim = null;
      markSpeaking(added.at(-1)?.speakerId || state.meeting.lastSpeakerId);
      persistLocal();
    } else {
      state.interim = interimFromEvent(state.meeting, event, { reconnected: reconnectedNow });
      if (state.interim?.speakerId) markSpeaking(state.interim.speakerId);
    }
    renderTranscript();
    renderSpeakers();
  }
}

function markSpeaking(speakerId) {
  if (!speakerId) return;
  state.speakingId = speakerId;
  state.lastSpeechAt = Date.now();
}

function currentSpeakingId() {
  return speakingSpeakerId({
    speakerId: state.speakingId,
    lastSpeechAt: state.lastSpeechAt,
  });
}

function onKey(event) {
  if (isTypingTarget(event.target) || state.editingSpeakerId) return;
  if (event.key === "a" || event.key === "A" || event.key === "0") {
    setAttribution(state.meeting, "auto");
    render();
    return;
  }
  const num = Number(event.key);
  if (num >= 1 && num <= 9) {
    const speaker = state.meeting.speakers.find((s) => s.index === num);
    if (speaker) {
      setAttribution(state.meeting, speaker.id);
      render();
    }
  }
}

function isTypingTarget(target) {
  const tag = target?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || Boolean(target?.isContentEditable);
}

function render() {
  els.title.value = state.meeting.title || "";
  renderSpeakers();
  renderTranscript();
  renderControls();
  renderClock();
}

function renderControls() {
  const status = state.meeting.status;
  els.start.disabled = status === "recording";
  els.pause.disabled = status !== "recording" && status !== "paused";
  els.pause.textContent = status === "paused" ? "Resume" : "Pause";
  els.stop.disabled = status === "idle" || status === "stopped";
  els.auto.classList.toggle("active", state.meeting.attribution === "auto");
  if (status === "idle") els.status.textContent = "Ready";
  if (status === "paused") els.status.textContent = "Paused";
  if (status === "stopped") els.status.textContent = "Stopped";
  if (status === "recording" && state.settings.demoMode) els.status.textContent = "Listening (demo)";
}

function applySpeakerChrome(node, speaker) {
  const color = speakerColor(speaker.index);
  node.style.setProperty("--spk-bg", color.bg);
  node.style.setProperty("--spk-ink", color.ink);
  node.style.setProperty("--spk-glow", color.glow);
}

function renderSpeakers() {
  if (state.editingSpeakerId) {
    updateSpeakerHighlights();
    return;
  }
  els.speakers.replaceChildren();
  const speakingId = currentSpeakingId();
  for (const speaker of state.meeting.speakers) {
    const wrap = document.createElement("div");
    wrap.className = "speaker-card";
    wrap.dataset.speakerId = speaker.id;
    applySpeakerChrome(wrap, speaker);
    if (state.meeting.attribution === speaker.id) wrap.classList.add("manual");
    if (speakingId === speaker.id) wrap.classList.add("speaking");

    const button = document.createElement("button");
    button.type = "button";
    button.className = "speaker-btn";
    button.dataset.speakerId = speaker.id;
    button.setAttribute("aria-pressed", state.meeting.attribution === speaker.id ? "true" : "false");
    const index = document.createElement("span");
    index.className = "speaker-index";
    index.textContent = String(speaker.index);
    const name = document.createElement("span");
    name.className = "speaker-name";
    name.textContent = speaker.name;
    name.title = "Click or double-click to rename";
    button.append(index, name);
    button.addEventListener("click", (event) => {
      if (event.target === name) {
        beginRename(speaker.id);
        return;
      }
      setAttribution(state.meeting, speaker.id);
      render();
    });
    button.addEventListener("dblclick", (event) => {
      event.preventDefault();
      beginRename(speaker.id);
    });
    name.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      beginRename(speaker.id);
    });

    wrap.append(button);
    if (speaker.index > 6) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "tiny";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        const result = removeSpeaker(state.meeting, speaker.id);
        if (!result.ok) setBanner(result.reason);
        persistLocal();
        render();
      });
      wrap.append(remove);
    }
    els.speakers.appendChild(wrap);
  }
}

function updateSpeakerHighlights() {
  const speakingId = currentSpeakingId();
  for (const card of els.speakers.querySelectorAll(".speaker-card")) {
    card.classList.toggle("speaking", card.dataset.speakerId === speakingId);
    card.classList.toggle("manual", state.meeting.attribution === card.dataset.speakerId);
  }
}

function beginRename(speakerId) {
  const speaker = speakerById(state.meeting, speakerId);
  const card = els.speakers.querySelector(`.speaker-card[data-speaker-id="${speakerId}"]`);
  if (!speaker || !card) return;
  state.editingSpeakerId = speakerId;
  const name = card.querySelector(".speaker-name");
  const input = document.createElement("input");
  input.className = "speaker-rename";
  input.value = speaker.name;
  input.setAttribute("aria-label", `Rename ${speaker.name}`);
  name.replaceWith(input);
  input.focus();
  input.select();
  const finish = (save) => {
    if (state.editingSpeakerId !== speakerId) return;
    if (save) renameSpeaker(state.meeting, speakerId, input.value);
    state.editingSpeakerId = null;
    persistLocal();
    render();
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
}

function renderTranscript() {
  els.transcript.replaceChildren();
  const speakingId = currentSpeakingId();
  const latestId = state.meeting.lines.at(-1)?.id;
  for (const line of state.meeting.lines) {
    els.transcript.appendChild(lineElement(line, {
      latest: line.id === latestId,
      speaking: speakingId === line.speakerId && line.id === latestId,
    }));
  }
  if (state.interim?.text) {
    const speaker = speakerById(state.meeting, state.interim.speakerId);
    els.interim.hidden = false;
    els.interim.classList.toggle("speaking", speakingId === state.interim.speakerId);
    if (speaker) applySpeakerChrome(els.interim, speaker);
    els.interim.replaceChildren();
    const who = document.createElement("span");
    who.className = "interim-name";
    who.textContent = speakerName(state.meeting, state.interim.speakerId);
    els.interim.append(who, document.createTextNode(`: ${state.interim.text}`));
  } else {
    els.interim.hidden = true;
    els.interim.classList.remove("speaking");
    els.interim.replaceChildren();
  }
  els.transcript.parentElement.scrollTop = els.transcript.parentElement.scrollHeight;
}

function lineElement(line, { latest = false, speaking = false } = {}) {
  const row = document.createElement("article");
  row.className = "line";
  if (latest) row.classList.add("latest");
  if (speaking) row.classList.add("speaking");
  row.dataset.lineId = line.id;
  const speaker = speakerById(state.meeting, line.speakerId);
  if (speaker) applySpeakerChrome(row, speaker);

  const meta = document.createElement("div");
  meta.className = "line-meta";
  const time = document.createElement("span");
  time.className = "stamp";
  time.textContent = formatTimestamp(line.startMs || 0);
  const label = document.createElement("span");
  label.className = "line-name";
  label.textContent = speakerName(state.meeting, line.speakerId);
  const who = document.createElement("select");
  who.className = "line-speaker";
  for (const speaker of state.meeting.speakers) {
    const option = document.createElement("option");
    option.value = speaker.id;
    option.textContent = speaker.name;
    if (speaker.id === line.speakerId) option.selected = true;
    who.appendChild(option);
  }
  who.addEventListener("change", () => {
    reassignLine(state.meeting, line.id, who.value);
    persistLocal();
    render();
  });
  meta.append(time, label, who);

  const text = document.createElement("div");
  text.className = "line-text";
  text.contentEditable = "true";
  text.spellcheck = true;
  text.textContent = line.text;
  text.addEventListener("blur", () => {
    editLine(state.meeting, line.id, text.textContent);
    persistLocal();
  });

  row.append(meta, text);
  return row;
}

function renderClock() {
  els.clock.textContent = formatTimestamp(elapsedMs());
}

function elapsedMs() {
  if (!state.meeting.startedAt) return 0;
  const end = state.meeting.endedAt || Date.now();
  let paused = state.pausedAccumMs;
  if (state.meeting.status === "paused" && state.pauseStartedAt) paused += Date.now() - state.pauseStartedAt;
  return Math.max(0, end - state.meeting.startedAt - paused);
}

function startTimers() {
  stopTimers();
  state.localTimer = setInterval(() => persistLocal(), 2000);
  state.driveTimer = setInterval(() => autosaveDrive(), 20000);
  state.clockTimer = setInterval(() => renderClock(), 500);
  state.speakTimer = setInterval(() => {
    const speaking = currentSpeakingId();
    if (!speaking && state.speakingId) {
      state.speakingId = null;
      updateSpeakerHighlights();
      renderTranscript();
    } else {
      updateSpeakerHighlights();
    }
  }, 200);
}

function stopTimers() {
  clearInterval(state.localTimer);
  clearInterval(state.driveTimer);
  clearInterval(state.clockTimer);
  clearInterval(state.speakTimer);
}

function persistLocal() {
  state.meeting.elapsedMs = elapsedMs();
  if (state.meeting.status === "idle" && !state.meeting.lines.length) return;
  saveCurrentMeeting(state.meeting);
}

async function autosaveDrive(force = false) {
  if (!state.meeting.lines.length && !force) return;
  if (!state.settings.demoMode && !driveConfigured(state.settings)) return;
  if (!state.settings.demoMode && !driveTokenValid()) {
    try {
      await connectDrive(state.settings, { interactive: false });
    } catch {
      state.driveStatus = "Drive sign-in needed";
      if (force) setBanner("Google Drive needs a fresh sign-in. Open Settings and press Connect Google Drive. The transcript is still saved in this browser.");
      return;
    }
  }
  try {
    state.meeting._txtName = transcriptFilename(state.meeting, "txt");
    state.meeting._jsonName = transcriptFilename(state.meeting, "json");
    const result = await saveTranscriptFiles({
      settings: state.settings,
      meeting: state.meeting,
      text: formatTranscript(state.meeting),
      json: JSON.stringify(state.meeting, null, 2),
    });
    state.meeting.driveFileId = result.txtId;
    state.meeting.driveJsonId = result.jsonId;
    state.settings.driveFolderId = result.folderId;
    saveSettings(state.settings);
    state.driveStatus = "Saved to Drive";
    persistLocal();
  } catch (err) {
    state.driveStatus = err.message || "Drive save failed";
    if (force) setBanner(state.driveStatus);
  }
}

function downloadTranscript() {
  const blob = new Blob([formatTranscript(state.meeting)], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = transcriptFilename(state.meeting, "txt");
  a.click();
  URL.revokeObjectURL(url);
}

function openSettings(open) {
  els.settings.hidden = !open;
  if (open) fillSettingsForm();
}

function fillSettingsForm() {
  document.getElementById("api-key").value = state.settings.apiKey || "";
  document.getElementById("language").value = state.settings.language || "en";
  document.getElementById("google-client-id").value = state.settings.googleClientId || "";
  document.getElementById("drive-folder").value = state.settings.driveFolderName || "Meeting transcripts";
  document.getElementById("demo-mode").checked = Boolean(state.settings.demoMode);
  document.getElementById("origin-hint").textContent = location.origin;
}

function saveSettingsFromForm() {
  state.settings = saveSettings({
    ...state.settings,
    apiKey: document.getElementById("api-key").value.trim(),
    language: document.getElementById("language").value,
    googleClientId: document.getElementById("google-client-id").value.trim(),
    driveFolderName: document.getElementById("drive-folder").value.trim() || "Meeting transcripts",
    demoMode: document.getElementById("demo-mode").checked,
  });
  setBanner("Settings saved in this browser only.");
  openSettings(false);
}

async function connectDriveFromUi() {
  saveSettingsFromForm();
  openSettings(true);
  try {
    await connectDrive(state.settings, { interactive: true });
    setBanner(state.settings.demoMode ? "Demo Drive is ready." : "Google Drive connected.");
  } catch (err) {
    setBanner(err.message || "Could not connect Google Drive.");
  }
}

function setBanner(text) {
  els.banner.hidden = !text;
  els.banner.textContent = text || "";
}
