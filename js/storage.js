import { STORAGE_PREFIX, cloneMeeting } from "./meeting.js";

const SETTINGS_KEY = `${STORAGE_PREFIX}settings`;
const CURRENT_KEY = `${STORAGE_PREFIX}current`;
const MOCK_DRIVE_KEY = `${STORAGE_PREFIX}mock-drive`;

const DEFAULT_SETTINGS = {
  apiKey: "",
  language: "en",
  googleClientId: "",
  driveFolderName: "Meeting transcripts",
  driveFolderId: "",
  demoMode: false,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  const toStore = {
    apiKey: settings.apiKey || "",
    language: settings.language || "en",
    googleClientId: settings.googleClientId || "",
    driveFolderName: settings.driveFolderName || "Meeting transcripts",
    driveFolderId: settings.driveFolderId || "",
    demoMode: Boolean(settings.demoMode),
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(toStore));
  return toStore;
}

export function clearApiKey() {
  const settings = loadSettings();
  settings.apiKey = "";
  saveSettings(settings);
}

export function saveCurrentMeeting(meeting) {
  if (!meeting) {
    localStorage.removeItem(CURRENT_KEY);
    return;
  }
  const payload = {
    savedAt: Date.now(),
    meeting: cloneMeeting(meeting),
  };
  localStorage.setItem(CURRENT_KEY, JSON.stringify(payload));
}

export function loadCurrentMeeting() {
  try {
    const raw = localStorage.getItem(CURRENT_KEY);
    if (!raw) return null;
    const payload = JSON.parse(raw);
    if (!payload?.meeting) return null;
    return payload;
  } catch {
    return null;
  }
}

export function clearCurrentMeeting() {
  localStorage.removeItem(CURRENT_KEY);
}

export function loadMockDrive() {
  try {
    return JSON.parse(localStorage.getItem(MOCK_DRIVE_KEY) || '{"folder":"Meeting transcripts","files":{}}');
  } catch {
    return { folder: "Meeting transcripts", files: {} };
  }
}

export function saveMockDrive(store) {
  localStorage.setItem(MOCK_DRIVE_KEY, JSON.stringify(store));
}
