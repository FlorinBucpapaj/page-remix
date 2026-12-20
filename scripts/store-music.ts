// "Switchback" — original Page Remix score, Apache-2.0. No samples or SoundFonts.
// 24 bars of 4/4 at 120 BPM. The first full downbeat is the 12s comparison wipe.
import { spawnSync } from 'node:child_process';

export const duration = 48;
export const clicks = [5, 6, 7.5, 9, 11, 17, 18.5, 28.5];
export const rate = 48000;
const tau = Math.PI * 2;
const frames = rate * duration;

// Constant-power pan and a short de-click at each end of a voice.
export function voice(bus: Float32Array, at: number, length: number, level: number, pan: number, wave: (t: number) => number) {
  const first = Math.round(at * rate);
  const left = Math.sqrt(1 - pan), right = Math.sqrt(1 + pan);
  for (let i = 0; i < length * rate && i + first < frames; i++) {
    const t = i / rate;
    const v = wave(t) * level * Math.min(1, t * 950, (length - t) * 80);
    bus[2 * (i + first)] += v * left;
    bus[2 * (i + first) + 1] += v * right;
  }
}

/** Isolate the original click and sweep stem before AAC encoding. Running the
 * original score preserves the exact seeded noise sequence for every effect. */
export function transitionEffects() {
  const { music, soundtrack } = compose();
  return soundtrack.map((v, i) => v - music[i]);
}

function compose() {
  const keys = new Float32Array(frames * 2);
  const drums = new Float32Array(frames * 2);
  const effects = new Float32Array(frames * 2);
  let seed = 8981;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2147483648 - 1);
  const hz = (m: number) => tau * 440 * 2 ** ((m - 69) / 12);
  const { sin, exp } = Math;
  function key(at: number, note: number, level: number, pan: number, decay: number, bell = false) {
    const w = hz(note);
    voice(keys, at, decay * 4, level, pan, t => {
      const p = w * t;
      const strike = exp(-t * 12);
      return (sin(p + (.28 + strike * .85) * sin(p * (bell ? 2.005 : 1.002))) +
        .24 * sin(p * 1.004) + .17 * strike * sin(3 * p)) * exp(-t / decay) * Math.min(1, t * 240);
    });
  }
  function bass(at: number, note: number, length: number) {
    const w = hz(note);
    voice(keys, at, length, .28, 0, t => {
      const p = w * t;
      return (sin(p) + .27 * sin(2 * p) + .16 * sin(3 * p)) *
        Math.min(1, t * 130, (length - t) * 22) * exp(-1.6 * t);
    });
  }
  function kick(at: number, gain = 1) {
    voice(drums, at, .38, .63 * gain, 0, t =>
      (sin(tau * (54 * t + 2.8 * (1 - exp(-40 * t)))) + .22 * noise() * exp(-490 * t)) * exp(-11 * t));
  }
  function hat(at: number, length: number, level: number, pan: number) {
    let last = 0;
    voice(drums, at, length, level, pan, t => {
      const x = noise(), high = x - last;
      last = x;
      return high * exp(-5 * t / length);
    });
  }
  function clap(at: number, gain: number) {
    voice(drums, at, .18, .16 * gain, 0, t => sin(tau * 196 * t) * exp(-29 * t));
    for (const p of [-.4, .4]) {
      let lp = 0;
      voice(drums, at + .004 * (1 + p), .24, .18 * gain, p, t => {
        lp += .55 * (noise() - lp);
        return lp * (t < .03 ? exp(-145 * (t % .01)) : .76 * exp(-17 * (t - .03)));
      });
    }
  }
  function sweep(end: number, len: number, gain: number, pan: number) {
    let lp = 0;
    voice(effects, end - len, len + .22, gain, pan, t => {
      const u = t <= len ? (t / len) ** 2 : exp(-18 * (t - len));
      lp += (.012 + u * .17) * (noise() - lp);
      return lp * u;
    });
  }

  // Bass root, four close-voiced keys. D major with a suspended turnaround.
  const chords = {
    D: [38, 54, 57, 61, 64], B: [35, 54, 57, 62, 66], G: [31, 55, 59, 62, 69],
    A: [33, 52, 57, 59, 64], F: [30, 52, 57, 61, 64], E: [40, 55, 59, 62, 66],
    R: [38, 54, 57, 62, 64],
  };
  const bars = 'DBGEGAGAFBGDEAGAGAFBEADR'.split('') as (keyof typeof chords)[];
  // Lead phrases are written in eighth notes. Zero is a rest.
  const motifs = [
    [74, 0, 69, 71, 0, 76, 74, 0], [0, 71, 0, 69, 66, 0, 0, 69],
    [71, 0, 74, 0, 0, 78, 76, 74], [0, 73, 0, 71, 69, 0, 64, 0],
    [78, 0, 76, 0, 73, 0, 69, 73], [74, 0, 71, 0, 0, 66, 69, 0],
    [76, 0, 0, 71, 0, 67, 69, 71], [73, 0, 76, 0, 81, 0, 0, 0],
  ];
  const melody = [0, 1, -1, -1, 2, -1, 2, 3, 4, 5, 2, 0, 6, 7, -1, 3, 2, 7, 4, 5, 6, 3, 0, -1];
  for (const [bar, chord] of bars.entries()) {
    const at = 2 * bar;
    const [root, ...notes] = chords[chord];
    const drive = (bar >= 6 && bar < 14) || (bar >= 16 && bar < 19);
    const groove = drive || (bar >= 2 && bar < 5) || bar === 15 || bar === 19;
    const resolve = bar >= 22;
    for (const [i, n] of notes.entries()) {
      const pan = [-.45, .25, -.18, .5][i];
      key(at + i * .012, n, .081, pan, resolve ? .95 : .43);
      voice(keys, at, resolve ? 2 : 1.97, .033, -pan, t => {
        const p = t * hz(n);
        return (sin(p * .998) + sin(p * 1.002)) * Math.min(1, t * 5, (2 - t) * 3);
      });
      if (groove) for (const offset of [.765, 1.52]) key(at + offset + i * .006, n, .05, -pan, .19);
    }
    if (melody[bar] >= 0) motifs[melody[bar]].forEach((note, j) => {
      if (note) key(at + j * .25 + (j % 2 ? .012 : 0), note, j === 0 ? .12 : .093, .16 * sin(j), .26, true);
    });
    if (bar === 23) [62, 69, 74, 78].forEach((n, i) => key(at + i * .07, n, .085, -.45 + .3 * i, .65, true));
    bass(at, root, groove ? .39 : 1.2);
    if (groove) {
      bass(at + .76, root, .2);
      bass(at + 1.02, root, .38);
      bass(at + 1.51, root + (bar % 2 ? 7 : 12), .28);
    }
    if (bar < 23) kick(at, drive ? 1 : .69);
    if (drive || bar === 15) for (const off of [.5, 1, 1.5]) kick(at + off, .78);
    else if (groove) kick(at + 1, .85);
    if (groove || bar === 21) {
      clap(at + .509, .84);
      clap(at + 1.508, 1);
      for (let j = 0; j < 8; j++)
        hat(at + j * .25 + (j % 2 ? .009 : 0), drive && j % 2 ? .165 : .068, j % 2 ? .069 : .036, j % 2 ? -.3 : .32);
      if (drive) hat(at + 1.886, .08, .043, .46);
    }
    if (bar === 5 || bar === 15) for (let j = 0; j < 12; j++) {
      hat(at + j * .125, .105, .04 + j * .004, sin(j) * .44);
      if (bar === 5) key(at + j * .125, notes[j % 4] + 12, .047, -.3, .14, true);
    }
  }
  for (const s of [4, 12, 16, 20, 26, 32, 38, 42]) sweep(s, s === 12 ? 1.45 : .44, s === 12 ? .225 : .122, -.19);
  for (const s of clicks) {
    voice(effects, s, .074, .14, .11, t => (sin(6900 * t) + noise() * .48) * exp(-89 * t));
    voice(effects, s + .023, .062, .095, .11, t => sin(4700 * t) * exp(-83 * t));
  }
  // Rhythmic ducking, stereo cross-delay, soft saturation and a clean release.
  const mix = new Float32Array(keys.length);
  const lag = .375 * rate * 2;
  for (let i = 0; i < mix.length; i++) {
    const t = i / (2 * rate);
    if (i >= lag) keys[i] += keys[(i - lag) ^ 1] * .145;
    const duck = 1 - .29 * exp(-18 * (t % .5));
    const gain = Math.min(1, (duration - t) / .72);
    mix[i] = Math.tanh(keys[i] * duck + drums[i]) * gain;
    effects[i] = mix[i] + effects[i] * gain;
  }
  return { music: mix, soundtrack: effects };
}

export function score(ffmpeg: string, music: string, soundtrack: string) {
  const audio = compose();
  for (const [name, file] of [['music', music], ['soundtrack', soundtrack]] as const) {
    const run = (filter: string, args: string[]) => {
      const r = spawnSync(ffmpeg, ['-nostdin', '-y', '-hide_banner', '-f', 'f32le', '-ar', String(rate),
        '-ac', '2', '-i', 'pipe:0', '-af', filter, ...args], { input: audio[name], timeout: 90000 });
      if (r.error) throw r.error;
      if (r.status) throw Error(r.stderr.toString());
      return r.stderr.toString();
    };
    const norm = 'loudnorm=I=-14:TP=-2:LRA=9:print_format=json';
    const log = run(norm, ['-f', 'null', '-']);
    const m = JSON.parse(log.slice(log.lastIndexOf('{'), log.lastIndexOf('}') + 1));
    const stats = ':measured_I=' + m.input_i + ':measured_TP=' + m.input_tp +
      ':measured_LRA=' + m.input_lra + ':measured_thresh=' + m.input_thresh + ':offset=' + m.target_offset;
    run(norm + stats + ':linear=true', ['-ar', String(rate), '-c:a', 'aac', '-b:a', '192k', file]);
  }
}
