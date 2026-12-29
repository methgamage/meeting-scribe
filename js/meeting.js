/** Pure meeting-transcript helpers. Safe to import from Node tests. */

export const STORAGE_PREFIX = "meeting-scribe:";
export const DEFAULT_SPEAKER_COUNT = 6;
export const SPEAKING_SILENCE_MS = 1500;

export const SPEAKER_COLORS = [
  { bg: "#d8efe4", ink: "#0d4f38", glow: "#1f8a5b" },
  { bg: "#d9e6f7", ink: "#163e72", glow: "#2b6cb0" },
  { bg: "#f8e0d2", ink: "#8a3410", glow: "#c05621" },
  { bg: "#eadcf8", ink: "#5b21b6", glow: "#7c3aed" },
  { bg: "#d5f0ee", ink: "#0f5f59", glow: "#0f766e" },
  { bg: "#f8d9e6", ink: "#9d174d", glow: "#be185d" },
  { bg: "#f3ebc8", ink: "#6b4f10", glow: "#a16207" },
  { bg: "#e4e7ec", ink: "#1f2937", glow: "#4b5563" },
];

export function uid(prefix = "id") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultSpeakerName(index) {
  return `Person ${index}`;
}

export function speakerColor(index) {
  return SPEAKER_COLORS[(Math.max(1, index) - 1) % SPEAKER_COLORS.length];
}

export function createSpeaker(index, extras = {}) {
  return {
    id: extras.id || uid("spk"),
    name: extras.name || defaultSpeakerName(index),
    index,
  };
}

export function defaultSpeakers(count = DEFAULT_SPEAKER_COUNT) {
  return Array.from({ length: count }, (_, i) => createSpeaker(i + 1));
}

export function ensureSpeakerSlots(meeting, count = DEFAULT_SPEAKER_COUNT) {
  if (!Array.isArray(meeting.speakers)) meeting.speakers = [];
  const used = new Set(meeting.speakers.map((s) => s.index));
  for (let index = 1; index <= count; index += 1) {
    if (!used.has(index)) meeting.speakers.push(createSpeaker(index));
  }
  meeting.speakers.sort((a, b) => a.index - b.index);
  return meeting;
}

export function createMeeting(partial = {}) {
  const speakers = partial.speakers?.length ? partial.speakers : defaultSpeakers();
  const meeting = {
    id: partial.id || uid("mtg"),
    title: partial.title || defaultMeetingTitle(),
    startedAt: partial.startedAt || null,
    endedAt: partial.endedAt || null,
    status: partial.status || "idle",
    speakers,
    lines: partial.lines || [],
    attribution: partial.attribution || "auto",
    elapsedMs: partial.elapsedMs || 0,
    driveFileId: partial.driveFileId || null,
    driveJsonId: partial.driveJsonId || null,
    socketGeneration: partial.socketGeneration || 0,
    diarizeMap: partial.diarizeMap || {},
    lastSpeakerId: partial.lastSpeakerId || speakers[0]?.id || null,
    reconnectNote: partial.reconnectNote || "",
  };
  return ensureSpeakerSlots(meeting);
}

export function defaultMeetingTitle(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `Meeting ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function speakerById(meeting, id) {
  return meeting.speakers.find((s) => s.id === id) || null;
}

export function speakerName(meeting, id) {
  return speakerById(meeting, id)?.name || "Unknown";
}

export function nextSpeakerIndex(meeting) {
  const used = new Set(meeting.speakers.map((s) => s.index));
  let n = 1;
  while (used.has(n)) n += 1;
  return n;
}

export function addSpeaker(meeting, name) {
  const index = nextSpeakerIndex(meeting);
  const speaker = createSpeaker(index, { name: name || defaultSpeakerName(index) });
  meeting.speakers.push(speaker);
  return speaker;
}

export function renameSpeaker(meeting, speakerId, name) {
  const speaker = speakerById(meeting, speakerId);
  if (!speaker) return false;
  const trimmed = String(name || "").trim();
  speaker.name = trimmed || defaultSpeakerName(speaker.index);
  return true;
}

export function removeSpeaker(meeting, speakerId) {
  if (meeting.speakers.length <= DEFAULT_SPEAKER_COUNT) {
    return { ok: false, reason: "Keep the six speaker slots." };
  }
  const idx = meeting.speakers.findIndex((s) => s.id === speakerId);
  if (idx < 0) return { ok: false, reason: "Speaker not found." };
  const fallback = meeting.speakers.find((s) => s.id !== speakerId);
  meeting.speakers.splice(idx, 1);
  for (const line of meeting.lines) {
    if (line.speakerId === speakerId) line.speakerId = fallback.id;
  }
  if (meeting.attribution === speakerId) meeting.attribution = "auto";
  if (meeting.lastSpeakerId === speakerId) meeting.lastSpeakerId = fallback.id;
  for (const [k, v] of Object.entries(meeting.diarizeMap)) {
    if (v === speakerId) meeting.diarizeMap[k] = fallback.id;
  }
  return { ok: true, fallbackId: fallback.id };
}

export function setAttribution(meeting, mode) {
  if (mode === "auto") {
    meeting.attribution = "auto";
    return true;
  }
  if (!speakerById(meeting, mode)) return false;
  meeting.attribution = mode;
  return true;
}

export function editLine(meeting, lineId, text) {
  const line = meeting.lines.find((l) => l.id === lineId);
  if (!line) return false;
  line.text = String(text ?? "");
  line.edited = true;
  return true;
}

export function reassignLine(meeting, lineId, speakerId) {
  const line = meeting.lines.find((l) => l.id === lineId);
  if (!line || !speakerById(meeting, speakerId)) return false;
  line.speakerId = speakerId;
  line.manualSpeaker = true;
  meeting.lastSpeakerId = speakerId;
  return true;
}

export function formatTimestamp(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatTranscript(meeting) {
  const lines = [];
  lines.push(meeting.title || "Meeting");
  if (meeting.startedAt) lines.push(`Started: ${new Date(meeting.startedAt).toLocaleString()}`);
  if (meeting.endedAt) lines.push(`Ended: ${new Date(meeting.endedAt).toLocaleString()}`);
  lines.push(`Speakers: ${meeting.speakers.map((s) => s.name).join(", ")}`);
  lines.push("");
  for (const line of meeting.lines) {
    const stamp = formatTimestamp(line.startMs || 0);
    lines.push(`[${stamp}] ${speakerName(meeting, line.speakerId)}`);
    lines.push(line.text || "");
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

export function transcriptFilename(meeting, ext = "txt") {
  const started = meeting.startedAt ? new Date(meeting.startedAt) : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}${pad(started.getMinutes())}`;
  const safe = String(meeting.title || "Meeting")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "Meeting";
  return `${stamp} - ${safe}.${ext}`;
}

/**
 * Map a diarization id from the current socket onto a meeting speaker.
 * Speaker numbers can reset when the socket reconnects, so the map is
 * per socket generation. After a reconnect, new ids reuse existing
 * speakers in last-spoken order before creating anyone new.
 */
export function mapDiarizeSpeaker(meeting, diarizeId, { reconnected = false } = {}) {
  const key = String(diarizeId);
  if (meeting.diarizeMap[key]) return meeting.diarizeMap[key];

  const mappedIds = new Set(Object.values(meeting.diarizeMap));
  const unused = meeting.speakers.filter((s) => !mappedIds.has(s.id));

  let chosen = null;
  if (reconnected && unused.length) {
    const lastSpoken = lastSpokenOrder(meeting);
    chosen = lastSpoken.find((s) => unused.some((u) => u.id === s.id)) || unused[0];
  } else if (unused.length && Object.keys(meeting.diarizeMap).length < meeting.speakers.length) {
    chosen = unused[0];
  }

  if (!chosen) chosen = addSpeaker(meeting);
  meeting.diarizeMap[key] = chosen.id;
  return chosen.id;
}

export function lastSpokenOrder(meeting) {
  const seen = new Set();
  const order = [];
  for (let i = meeting.lines.length - 1; i >= 0; i -= 1) {
    const id = meeting.lines[i].speakerId;
    if (!seen.has(id) && speakerById(meeting, id)) {
      seen.add(id);
      order.push(speakerById(meeting, id));
    }
  }
  for (const speaker of meeting.speakers) {
    if (!seen.has(speaker.id)) order.push(speaker);
  }
  return order;
}

export function beginSocketGeneration(meeting, { reconnected = false } = {}) {
  meeting.socketGeneration = (meeting.socketGeneration || 0) + 1;
  meeting.diarizeMap = {};
  if (reconnected) {
    meeting.reconnectNote = "Connection restored. Speaker labels were rematched; check them if a name looks wrong.";
  }
  return meeting.socketGeneration;
}

export function resolveSpeakerId(meeting, diarizeId, { reconnected = false } = {}) {
  if (meeting.attribution && meeting.attribution !== "auto") {
    return meeting.attribution;
  }
  if (diarizeId === undefined || diarizeId === null || diarizeId === "") {
    return meeting.lastSpeakerId || meeting.speakers[0]?.id;
  }
  return mapDiarizeSpeaker(meeting, diarizeId, { reconnected });
}

export function wordsFromEvent(event) {
  if (Array.isArray(event?.words) && event.words.length) return event.words;
  const text = String(event?.text || "").trim();
  if (!text) return [];
  return [{ text, start: event.start || 0, end: (event.start || 0) + (event.duration || 0), speaker: event.speaker }];
}

export function groupWordsBySpeaker(words) {
  const groups = [];
  for (const word of words) {
    const speaker = word.speaker;
    const last = groups[groups.length - 1];
    if (last && last.speaker === speaker) {
      last.words.push(word);
      last.text = `${last.text} ${word.text}`.replace(/\s+/g, " ").trim();
      last.end = word.end ?? last.end;
    } else {
      groups.push({
        speaker,
        words: [word],
        text: String(word.text || "").trim(),
        start: word.start ?? 0,
        end: word.end ?? word.start ?? 0,
      });
    }
  }
  return groups.filter((g) => g.text);
}

export function appendFinalEvent(meeting, event, { socketOffsetMs = 0, reconnected = false } = {}) {
  const words = wordsFromEvent(event);
  const groups = meeting.attribution !== "auto"
    ? [{
        speaker: null,
        text: String(event.text || words.map((w) => w.text).join(" ")).trim(),
        start: event.start ?? words[0]?.start ?? 0,
        end: (event.start ?? 0) + (event.duration ?? 0),
      }]
    : groupWordsBySpeaker(words);

  const added = [];
  for (const group of groups) {
    if (!group.text) continue;
    const speakerId = resolveSpeakerId(meeting, group.speaker, { reconnected });
    const startMs = socketOffsetMs + Math.round((group.start || 0) * 1000);
    const endMs = socketOffsetMs + Math.round((group.end || group.start || 0) * 1000);
    const line = {
      id: uid("ln"),
      speakerId,
      text: group.text,
      startMs,
      endMs,
      edited: false,
      manualSpeaker: meeting.attribution !== "auto",
    };
    meeting.lines.push(line);
    meeting.lastSpeakerId = speakerId;
    added.push(line);
  }
  return added;
}

export function speakerIdFromEvent(event) {
  const words = wordsFromEvent(event);
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const speaker = words[i]?.speaker;
    if (speaker !== undefined && speaker !== null && speaker !== "") return speaker;
  }
  if (event?.speaker !== undefined && event?.speaker !== null && event?.speaker !== "") return event.speaker;
  return null;
}

export function interimFromEvent(meeting, event, { reconnected = false } = {}) {
  const text = String(event?.text || "").trim();
  if (!text) return null;
  const diarizeId = speakerIdFromEvent(event);
  const speakerId = resolveSpeakerId(meeting, diarizeId, { reconnected });
  return { text, speakerId, diarizeId };
}

export function speakingSpeakerId({ speakerId, lastSpeechAt, now = Date.now(), silenceMs = SPEAKING_SILENCE_MS } = {}) {
  if (!speakerId || !lastSpeechAt) return null;
  if (now - lastSpeechAt > silenceMs) return null;
  return speakerId;
}

export function cloneMeeting(meeting) {
  return JSON.parse(JSON.stringify(meeting));
}
