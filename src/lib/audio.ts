// PCM16 conversion helpers for Gemini Live API (16kHz input, 24kHz output)

export function float32ToBase64PCM16(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToFloat32PCM16(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(len / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

// Stateful 24kHz -> 16kHz PCM16 resampler (prevents seam clicks/glitches across chunks)
export class PCMResampler24kTo16k {
  private pos = 0; // fractional position in input stream (ratio 1.5)
  private lastSample = 0;
  private hasLast = false;

  processBase64(base64: string): Uint8Array {
    const binary = atob(base64);
    const len = binary.length;
    const srcCount = Math.floor(len / 2);
    if (srcCount === 0) return new Uint8Array(0);

    const srcBytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      srcBytes[i] = binary.charCodeAt(i);
    }
    const srcView = new DataView(srcBytes.buffer);

    const out: number[] = [];
    const ratio = 24000 / 16000; // 1.5 input samples per output sample

    while (this.pos < srcCount) {
      const idx = Math.floor(this.pos);
      const frac = this.pos - idx;
      const s0 = idx === -1 ? this.lastSample : srcView.getInt16(idx * 2, true);
      const s1 = idx + 1 < srcCount ? srcView.getInt16((idx + 1) * 2, true) : s0;
      const sample = Math.round(s0 + (s1 - s0) * frac);
      out.push(Math.max(-32768, Math.min(32767, sample)));
      this.pos += ratio;
    }

    this.lastSample = srcView.getInt16((srcCount - 1) * 2, true);
    this.hasLast = true;
    this.pos -= srcCount;

    const dstBuffer = new ArrayBuffer(out.length * 2);
    const dstView = new DataView(dstBuffer);
    for (let i = 0; i < out.length; i++) {
      dstView.setInt16(i * 2, out[i], true);
    }
    return new Uint8Array(dstBuffer);
  }

  reset(): void {
    this.pos = 0;
    this.lastSample = 0;
    this.hasLast = false;
  }

  get initialized(): boolean {
    return this.hasLast;
  }
}

export class AudioStreamPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private nextTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private readonly sampleRate = 24000;

  ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: this.sampleRate });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  enqueueBase64PCM(base64: string): void {
    const ctx = this.ensureContext();
    const samples = base64ToFloat32PCM16(base64);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, this.sampleRate);
    audioBuffer.copyToChannel(samples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser ?? ctx.destination);

    const now = ctx.currentTime;
    if (this.nextTime < now) {
      this.nextTime = now + 0.06;
    }
    source.start(this.nextTime);
    this.nextTime += audioBuffer.duration;

    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
    };
  }

  getLevel(): number {
    if (!this.analyser) return 0;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i];
    return Math.min(1, sum / (data.length * 140));
  }

  // Immediate barge-in / interruption stop
  interrupt(): void {
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    this.sources.clear();
    if (this.ctx) {
      this.nextTime = this.ctx.currentTime;
    }
  }

  close(): void {
    this.interrupt();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.analyser = null;
    }
  }
}
