import { loadMockDrive, saveMockDrive } from "./storage.js";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GIS_SRC = "https://accounts.google.com/gsi/client";
const FOLDER_MIME = "application/vnd.google-apps.folder";

let gisPromise = null;
let tokenClient = null;
let cachedToken = null;

export function driveConfigured(settings) {
  return Boolean(settings?.googleClientId);
}

export async function connectDrive(settings, { interactive = true } = {}) {
  if (settings.demoMode) {
    cachedToken = { token: "demo", expiresAt: Date.now() + 60 * 60 * 1000 };
    return cachedToken.token;
  }
  if (!settings.googleClientId) throw new Error("Add a Google client ID in Settings first.");
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  await loadGis();
  return requestToken(settings.googleClientId, interactive && !cachedToken);
}

export function driveTokenValid() {
  return Boolean(cachedToken && cachedToken.expiresAt > Date.now() + 30_000);
}

export async function ensureMeetingFolder(settings) {
  const token = await connectDrive(settings, { interactive: false }).catch(async () => connectDrive(settings, { interactive: true }));
  const folderName = settings.driveFolderName || "Meeting transcripts";
  if (settings.demoMode) {
    const store = loadMockDrive();
    store.folder = folderName;
    saveMockDrive(store);
    return { id: "demo-folder", name: folderName, token };
  }
  if (settings.driveFolderId) {
    const existing = await driveGet(token, settings.driveFolderId).catch(() => null);
    if (existing && !existing.trashed) return { id: existing.id, name: existing.name, token };
  }
  const found = await findFolder(token, folderName);
  if (found) return { id: found.id, name: found.name, token };
  const created = await driveJson(token, "https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    body: { name: folderName, mimeType: FOLDER_MIME },
  });
  return { id: created.id, name: created.name, token };
}

export async function saveTranscriptFiles({ settings, meeting, text, json }) {
  const folder = await ensureMeetingFolder(settings);
  const txtName = meeting._txtName;
  const jsonName = meeting._jsonName;
  if (settings.demoMode) {
    const store = loadMockDrive();
    store.files[txtName] = { name: txtName, content: text, updatedAt: Date.now() };
    store.files[jsonName] = { name: jsonName, content: json, updatedAt: Date.now() };
    saveMockDrive(store);
    return { txtId: `demo-${txtName}`, jsonId: `demo-${jsonName}`, folderId: folder.id };
  }
  const txtId = await upsertTextFile({
    token: folder.token,
    folderId: folder.id,
    fileId: meeting.driveFileId,
    name: txtName,
    mimeType: "text/plain",
    content: text,
  });
  const jsonId = await upsertTextFile({
    token: folder.token,
    folderId: folder.id,
    fileId: meeting.driveJsonId,
    name: jsonName,
    mimeType: "application/json",
    content: json,
  });
  return { txtId, jsonId, folderId: folder.id };
}

async function upsertTextFile({ token, folderId, fileId, name, mimeType, content }) {
  if (fileId) {
    const updated = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": mimeType,
      },
      body: content,
    });
    if (updated.ok) return fileId;
  }
  const metadata = { name, mimeType, parents: [folderId] };
  const boundary = `scribe${Math.random().toString(16).slice(2)}`;
  const body =
    `--${boundary}\r\n` +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;
  const created = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!created.ok) throw new Error(await driveError(created, "Could not save the transcript to Google Drive."));
  const json = await created.json();
  return json.id;
}

async function findFolder(token, name) {
  const q = encodeURIComponent(`mimeType='${FOLDER_MIME}' and name='${name.replace(/'/g, "\\'")}' and trashed=false`);
  const data = await driveJson(token, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=10`);
  return data.files?.[0] || null;
}

async function driveGet(token, fileId) {
  return driveJson(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,trashed`);
}

async function driveJson(token, url, { method = "GET", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(await driveError(response, "Google Drive request failed."));
  return response.json();
}

async function driveError(response, fallback) {
  try {
    const data = await response.json();
    return data.error?.message || fallback;
  } catch {
    return fallback;
  }
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Google sign-in."));
    document.head.appendChild(script);
  });
  return gisPromise;
}

function requestToken(clientId, interactive) {
  return new Promise((resolve, reject) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(new Error(response.error_description || response.error || "Google sign-in was cancelled."));
          return;
        }
        const expiresIn = Number(response.expires_in) || 3600;
        cachedToken = {
          token: response.access_token,
          expiresAt: Date.now() + expiresIn * 1000,
        };
        resolve(cachedToken.token);
      },
    });
    tokenClient.requestAccessToken({ prompt: interactive ? "consent" : "" });
  });
}
