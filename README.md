# Meeting Scribe

Live meeting transcription for a laptop. The page listens on the built-in microphone, labels speakers, and saves the transcript in this browser and in Google Drive.

The site is static and is meant to be hosted on GitHub Pages.

## Use

1. Open the GitHub Pages URL on the laptop.
2. Open **Settings**, paste an xAI API key that can use speech-to-text, and save. The key stays in that browser only.
3. Optionally connect Google Drive (setup steps are on the Settings screen).
4. Press **Start**, allow the microphone, and leave the tab open.

**Auto speakers** uses xAI diarization. Six chips, Person 1 through Person 6, are ready from the start, and the list grows if the service returns more speaker ids. Click or double-click a chip name to rename that person; Enter saves, and every past and future line updates while recording continues. The chip of whoever is talking now glows in that speaker’s colour. Click a speaker chip, or press keys 1–6, to assign speech manually until you press **Auto speakers** (or A / 0). Any line can be reassigned or edited.

A closed lid or crash keeps the latest local copy. Reload the page and choose **Recover**. **Download** saves a text file.

Demo mode on the Settings screen plays a sample conversation with six speakers taking turns, with no microphone and no API key. Add `?demo=1` to the URL for the same mode.

## What stays private

This repository is public. Do not commit API keys, Google tokens, or transcripts. The page stores the API key, the Google client ID, and local meeting backups only in the browser.

The browser cannot set an `Authorization` header on a WebSocket. On Start, the page exchanges the API key for a short-lived token (`POST https://api.x.ai/v1/realtime/client_secrets`) and opens `wss://api.x.ai/v1/stt` with the subprotocol `xai-client-secret.<token>`. A new token is minted for every connection and reconnect.

## Local check

```bash
python3 -m http.server 8080
npm test
```

Then open `http://127.0.0.1:8080/?demo=1`.
