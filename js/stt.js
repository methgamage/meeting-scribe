const TOKEN_URL = "https://api.x.ai/v1/realtime/client_secrets";
const STT_URL = "wss://api.x.ai/v1/stt";

export async function mintEphemeralToken(apiKey, { expiresSeconds = 300 } = {}) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expires_after: { seconds: expiresSeconds } }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.error || body.message || `Could not mint a speech token (${response.status}).`;
    throw new Error(message);
  }
  if (!body.value) throw new Error("Speech token response did not include a value.");
  return body;
}

export function buildSttUrl({ language = "en" } = {}) {
  const params = new URLSearchParams({
    sample_rate: "16000",
    encoding: "pcm",
    interim_results: "true",
    diarize: "true",
    language,
    format: "true",
    endpointing: "700",
  });
  return `${STT_URL}?${params.toString()}`;
}

export class LiveSttSession {
  constructor({
    apiKey,
    language = "en",
    onEvent,
    onStatus,
    mock = false,
  } = {}) {
    this.apiKey = apiKey;
    this.language = language;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.mock = mock;
    this.ws = null;
    this.ready = false;
    this.closedByUser = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.mockTimer = null;
    this.mockStep = 0;
    this.audioQueue = [];
    this.shouldReconnect = false;
  }

  async start() {
    this.closedByUser = false;
    this.shouldReconnect = true;
    await this.connect(false);
  }

  async connect(reconnected) {
    this.ready = false;
    this.onStatus?.(reconnected ? "reconnecting" : "connecting");
    if (this.mock) {
      this.startMock(reconnected);
      return;
    }
    const token = await mintEphemeralToken(this.apiKey);
    const url = buildSttUrl({ language: this.language });
    await new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url, [`xai-client-secret.${token.value}`]);
      this.ws = ws;
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        this.onStatus?.("waiting");
      };
      ws.onmessage = (message) => {
        let event;
        try { event = JSON.parse(message.data); } catch { return; }
        if (event.type === "transcript.created") {
          this.ready = true;
          this.reconnectAttempt = 0;
          this.onStatus?.(reconnected ? "reconnected" : "listening");
          this.flushQueue();
          if (!settled) {
            settled = true;
            resolve();
          }
        }
        this.onEvent?.(event, { reconnected });
        if (event.type === "error" && !settled) {
          settled = true;
          reject(new Error(event.message || "Speech service error"));
        }
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Could not open the speech connection."));
        }
      };
      ws.onclose = () => {
        this.ready = false;
        if (this.ws === ws) this.ws = null;
        if (!this.closedByUser && this.shouldReconnect) this.scheduleReconnect();
        if (!settled) {
          settled = true;
          reject(new Error("Speech connection closed before it was ready."));
        }
      };
    });
  }

  sendAudio(buffer) {
    if (this.mock) return;
    if (this.ready && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buffer);
      return;
    }
    this.audioQueue.push(buffer);
    const maxChunks = 50;
    if (this.audioQueue.length > maxChunks) this.audioQueue.splice(0, this.audioQueue.length - maxChunks);
  }

  flushQueue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.audioQueue.length) {
      this.ws.send(this.audioQueue.shift());
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.closedByUser) return;
    const delay = Math.min(8000, 500 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.onStatus?.("reconnecting");
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.closedByUser) return;
      try {
        await this.connect(true);
      } catch (err) {
        this.onStatus?.("error", err.message);
        this.scheduleReconnect();
      }
    }, delay);
  }

  finalize() {
    if (this.mock) {
      this.emitMockFinal();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "finalize" }));
    }
  }

  async stop() {
    this.closedByUser = true;
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopMock();
    if (this.mock) {
      this.onEvent?.({ type: "transcript.done", text: "", duration: 0 }, { reconnected: false });
      this.onStatus?.("stopped");
      return;
    }
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2500);
        const previous = ws.onmessage;
        ws.onmessage = (message) => {
          previous?.(message);
          try {
            const event = JSON.parse(message.data);
            if (event.type === "transcript.done") {
              clearTimeout(timer);
              resolve();
            }
          } catch { /* ignore */ }
        };
        ws.send(JSON.stringify({ type: "audio.done" }));
      });
      try { ws.close(); } catch { /* ignore */ }
    }
    this.ws = null;
    this.ready = false;
    this.onStatus?.("stopped");
  }

  startMock(reconnected) {
    this.stopMock();
    this.ready = true;
    this.onEvent?.({ type: "transcript.created" }, { reconnected });
    this.onStatus?.(reconnected ? "reconnected" : "listening");
    let script = mockScript(this.mockStep, reconnected);
    let i = 0;
    const tick = () => {
      if (this.closedByUser || !this.mock) return;
      if (i >= script.length) {
        i = 0;
        this.mockStep += 1;
        script = mockScript(this.mockStep, reconnected);
      }
      const event = script[i];
      i += 1;
      this.onEvent?.(event, { reconnected });
      const delay = event?.demoDelayMs || 450;
      this.mockTimer = setTimeout(tick, delay);
    };
    this.mockTimer = setTimeout(tick, 250);
  }

  emitMockFinal() {
    this.onEvent?.({
      type: "transcript.partial",
      text: "Okay.",
      words: [{ text: "Okay.", start: 0, end: 0.4, speaker: 0 }],
      is_final: true,
      speech_final: true,
      start: 0,
      duration: 0.4,
    }, { reconnected: false });
  }

  stopMock() {
    if (this.mockTimer) {
      clearTimeout(this.mockTimer);
      this.mockTimer = null;
    }
  }
}

export function mockScript(step, reconnected) {
  const order = reconnected ? [1, 2, 3, 4, 5, 0] : [0, 1, 2, 3, 4, 5];
  const lines = [
    "Thanks for joining. Let's start with the budget.",
    "The draft is ready and I can share the numbers.",
    "Please walk us through the main changes.",
    "Hiring is on track for the next quarter.",
    "I can send the customer notes after this call.",
    "Let's confirm the owners before we close.",
  ];
  const events = [];
  let t = step * 36;
  order.forEach((speaker, idx) => {
    const text = lines[idx];
    const words = text.split(" ").map((word, wordIdx) => ({
      text: word,
      start: t + wordIdx * 0.25,
      end: t + wordIdx * 0.25 + 0.2,
      speaker,
    }));
    events.push({
      type: "transcript.partial",
      text: text.split(" ").slice(0, 3).join(" "),
      words: words.slice(0, 3),
      is_final: false,
      speech_final: false,
      start: t,
      duration: 0.8,
      demoDelayMs: 500,
    });
    events.push({
      type: "transcript.partial",
      text,
      words,
      is_final: true,
      speech_final: true,
      start: t,
      duration: words.length * 0.25,
      demoDelayMs: 1800,
    });
    t += 5;
  });
  return events;
}
