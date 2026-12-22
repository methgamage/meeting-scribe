const TARGET_RATE = 16000;
const CHUNK_MS = 100;

export class MicCapture {
  constructor({ onChunk, onError } = {}) {
    this.onChunk = onChunk;
    this.onError = onError;
    this.stream = null;
    this.context = null;
    this.source = null;
    this.processor = null;
    this.pending = [];
    this.pendingSamples = 0;
    this.muted = false;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
      },
    });
    this.context = new AudioContext();
    this.source = this.context.createMediaStreamSource(this.stream);
    const bufferSize = 4096;
    this.processor = this.context.createScriptProcessor(bufferSize, 1, 1);
    this.processor.onaudioprocess = (event) => {
      if (this.muted) return;
      const input = event.inputBuffer.getChannelData(0);
      const resampled = resample(input, this.context.sampleRate, TARGET_RATE);
      this.enqueue(resampled);
    };
    const mute = this.context.createGain();
    mute.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(mute);
    mute.connect(this.context.destination);
    if (this.context.state === "suspended") await this.context.resume();
  }

  enqueue(floatSamples) {
    this.pending.push(floatSamples);
    this.pendingSamples += floatSamples.length;
    const chunkSamples = Math.round((TARGET_RATE * CHUNK_MS) / 1000);
    while (this.pendingSamples >= chunkSamples) {
      const chunk = takeSamples(this.pending, chunkSamples);
      this.pendingSamples -= chunkSamples;
      this.onChunk?.(floatTo16BitPCM(chunk));
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  async stop() {
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    try { this.source?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.context && this.context.state !== "closed") await this.context.close();
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.context = null;
    this.pending = [];
    this.pendingSamples = 0;
  }
}

export function resample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = src - i0;
    output[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return output;
}

function takeSamples(chunks, count) {
  const out = new Float32Array(count);
  let offset = 0;
  while (offset < count && chunks.length) {
    const head = chunks[0];
    const need = count - offset;
    if (head.length <= need) {
      out.set(head, offset);
      offset += head.length;
      chunks.shift();
    } else {
      out.set(head.subarray(0, need), offset);
      chunks[0] = head.subarray(need);
      offset += need;
    }
  }
  return out;
}

export function floatTo16BitPCM(floatSamples) {
  const buffer = new ArrayBuffer(floatSamples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < floatSamples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, floatSamples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

export { TARGET_RATE, CHUNK_MS };
