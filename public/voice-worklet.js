/**
 * Voice input recorder (AudioWorklet). Turns microphone audio into 16 kHz mono
 * float32 chunks of 160 ms, and reports the loudness 20 times a second for the
 * waveform: {level} is min(1, RMS × 4) smoothed with a 75 ms attack and 200 ms
 * release (as in T3 Code's recorder), {rms} is the plain loudness over those
 * 50 ms (used to notice a silent microphone).
 */
const RATE = 16000;
const CHUNK = 2560; // 160 ms

class VoiceRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CHUNK);
    this.n = 0;
    this.step = sampleRate / RATE; // 1 when the context already runs at 16 kHz
    this.pos = 0;
    this.prev = 0;
    this.level = 0;
    this.every = Math.round(sampleRate / 20);
    this.sq = 0;
    this.sqN = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'flush') {
        if (this.n) this.port.postMessage({ pcm: this.buf.slice(0, this.n) });
        this.n = 0;
        this.port.postMessage({ flushed: true });
      }
    };
  }

  push(v) {
    this.buf[this.n++] = v;
    if (this.n === CHUNK) {
      this.port.postMessage({ pcm: this.buf.slice() });
      this.n = 0;
    }
  }

  meter(ch) {
    let sq = 0;
    for (let i = 0; i < ch.length; i++) sq += ch[i] * ch[i];
    const e = Math.min(1, Math.sqrt(sq / ch.length) * 4);
    this.level = e + (this.level - e) * Math.exp(-ch.length / sampleRate / (e > this.level ? 0.075 : 0.2));
    this.sq += sq;
    this.sqN += ch.length;
    if (this.sqN >= this.every) {
      this.port.postMessage({ level: this.level, rms: Math.sqrt(this.sq / this.sqN) });
      this.sq = this.sqN = 0;
    }
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    this.meter(ch);
    if (this.step === 1) {
      for (let i = 0; i < ch.length; i++) this.push(ch[i]);
      return true;
    }
    // linear resampling for contexts that couldn't run at 16 kHz
    for (let i = 0; i < ch.length; i++) {
      const cur = ch[i];
      while (this.pos <= 1) {
        this.push(this.prev + (cur - this.prev) * this.pos);
        this.pos += this.step;
      }
      this.pos -= 1;
      this.prev = cur;
    }
    return true;
  }
}

registerProcessor('voice-recorder', VoiceRecorder);
