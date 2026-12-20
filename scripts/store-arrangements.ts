// Five original scores for the same 48-second picture. No downloaded instruments.
import { duration, rate, voice } from './store-music';

const { sin, exp, min, PI } = Math;
const tau = 2 * PI;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const bus = () => new Float32Array(2 * rate * duration);
const pan = (i: number) => [-.42, .27, -.18, .49, -.29][i % 5];

// A cue is two seconds. Letters name chord voicings in the individual scores.
// The same clock gives three beats at 90, four at 120 or two at 60 BPM.
function cues(sequence: string, chords: Record<string, number[]>, play:
  (at: number, bar: number, root: number, notes: number[], full: boolean) => void) {
  const changes = sequence.replaceAll(' ', '');
  if (changes.length * 2 !== duration) throw Error('Incomplete arrangement');
  [...changes].forEach((id, bar) => {
    const [root, ...notes] = chords[id];
    play(bar * 2, bar, root, notes, (bar >= 6 && bar < 13) || (bar >= 16 && bar < 19));
  });
}

function studio() {
  const tones = bus(), rhythm = bus();
  let seed = 37201;
  const noise = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2147483648 - 1;
  function bass(at: number, note: number, len: number, level: number, decay = 1.45) {
    const w = tau * hz(note);
    voice(rhythm, at, len, level, 0, t =>
      min(1, t * 100, (len - t) * 22) * exp(-t * decay) *
      (sin(w * t) + .26 * sin(2 * w * t) + .18 * sin(3 * w * t) * exp(-4 * t)));
  }
  function kick(at: number, level: number, pitch = 53, snap = 2.5, decay = 12) {
    voice(rhythm, at, 6 / decay, level, 0, t =>
      sin(tau * (pitch * t + snap * (1 - exp(-39 * t)))) * exp(-decay * t));
  }
  function shaker(at: number, level: number, p: number, len = .11) {
    let prev = 0;
    voice(rhythm, at, len, level, p, t => {
      const s = noise(), high = s - prev;
      prev = s;
      return high * min(1, 85 * t) * exp(-5 * t / len);
    });
  }
  function clap(at: number, level: number, soft = false) {
    voice(rhythm, at, .15, level * .5, 0, t => sin(1130 * t) * exp(-35 * t));
    for (const [i, delay] of [0, .008, .021].entries()) {
      let low = 0, mid = 0;
      voice(rhythm, at + delay, .26, level, pan(i), t => {
        low += .055 * (mid - low);
        mid += (soft ? .24 : .56) * (noise() - mid);
        return (mid - low) * exp(-(i === 2 ? 19 : 76) * t);
      });
    }
  }
  function mallet(at: number, note: number, level: number, p: number, decay: number, glass = false) {
    const w = tau * hz(note);
    voice(tones, at, 5 * decay, level, p, t => {
      const x = w * t;
      return exp(-t / decay) * (sin(x) + exp(-22 * t) * (.43 * sin(x * (glass ? 2.752 : 4.02))
        + .17 * sin(6.08 * x)) + (glass ? .35 * sin(x * 1.003) : .1 * sin(x * 2)));
    });
  }
  // Cross-channel echo and a small diffuse room. Keep the kick and bass dry.
  function mix(echo: number, feedback: number, room: number, duck = 0) {
    const tap = Math.round(echo * rate) * 2;
    const early = [.0311, .0437, .0599, .0713].map(n => Math.round(n * rate) * 2);
    // Keep the delay input separate from the summed output. Only the wet
    // return recirculates, with total feedback below unity at every frequency.
    const wet = bus(), output = bus();
    for (let i = 0; i < tones.length; i++) {
      if (i >= tap) tones[i] += feedback * tones[(i - tap) ^ 1];
      for (const lag of early) if (i >= lag) {
        const k = (i - lag) ^ 1;
        wet[i] += .20 * (tones[k] + wet[k]);
      }
      const time = i / (2 * rate);
      const pump = 1 - duck * exp(-12 * (time % .5));
      const release = min(1, (duration - time) / .69);
      output[i] = Math.tanh((tones[i] + room * wet[i]) * pump + rhythm[i]) * release;
    }
    return output;
  }
  return { tones, rhythm, noise, bass, kick, shaker, clap, mallet, mix };
}

// Window Seat. Swung 3/4, restrained brush hits, soft tape flutter and Rhodes ninths.
function lofi() {
  const { tones, rhythm, noise, bass, kick, shaker, clap, mix } = studio();
  function piano(at: number, note: number, gain: number, p: number, decay = .59) {
    const w = tau * hz(note);
    voice(tones, at, 5 * decay, gain, p, t => {
      const x = w * t + .096 * sin(18 * (t + at)) + .022 * sin(57 * t);
      return min(1, t * 160) * exp(-t / decay) *
        (sin(x + .62 * exp(-7 * t) * sin(2 * x)) + .26 * sin(.997 * x) + .12 * sin(2.004 * x));
    });
  }
  let dust = 0;
  voice(rhythm, 0, duration, .011, 0, () => {
    dust += .22 * (noise() - dust);
    return dust + (noise() > .9998 ? 2 * noise() : 0);
  });
  const changes = {
    D: [38, 53, 57, 60, 64], G: [31, 53, 58, 62, 69], C: [36, 52, 58, 62, 69],
    F: [29, 53, 57, 60, 64], B: [34, 53, 57, 62, 65], A: [33, 55, 58, 61, 64],
  };
  const answers = [[76, 72, 69, 0, 65, 0], [70, 0, 69, 65, 62, 0],
    [72, 74, 0, 69, 0, 65], [0, 65, 69, 0, 72, 76]];
  cues('DGCFBA FBGC FDGA DG FBGC ADCF', changes, (s, b, root, notes, full) => {
    const last = b === 23;
    notes.forEach((n, i) => {
      piano(s + .008 * i, n, .089, pan(i), last ? 1.1 : .52);
      if (full || b === 4) piano(s + 1.066 + .012 * i, n, .055, -pan(i), .27);
    });
    const phrase = [0, 1, -1, -1, 2, -1, 3, 2, 1, -1, 0, 3, 1, -1, 0, -1, 2, 3, 1, -1, -1, 0, -1, -1][b];
    if (phrase >= 0) answers[phrase].forEach((n, i) => {
      if (n) piano(s + Math.floor(i / 2) * 2 / 3 + (i % 2 ? .395 : .02), n, .095, .19, .31);
    });
    bass(s, root, 1.5, .25, 1.12);
    if (last) return;
    kick(s, full ? .46 : .32, 56, 1.06, 10);
    if (b === 0 || b === 5 || b === 20) return;
    clap(s + .69, .215, true);
    if (full) {
      kick(s + 1.07, .27, 56, .89);
      bass(s + 1.344, root + 7, .51, .17);
      clap(s + 1.737, .075, true);
    }
    for (const t of [0, .395, .667, 1.062, 1.334, 1.729])
      shaker(s + t, t === .395 || t === 1.729 ? .076 : .038, .31, .17);
  });
  return mix(.395, .13, .38);
}

// Prism Run. Layered, band-limited saws in stereo with a dotted-eighth lead.
function pop() {
  const { tones, bass, kick, shaker, clap, mallet, mix } = studio();
  const table = new Float32Array(8192);
  for (let i = 0; i < table.length; i++) for (let h = 1; h <= 18; h++)
    table[i] += sin(tau * h * i / table.length) * (1 - h / 19) / h;
  function saw(at: number, note: number, len: number, gain: number) {
    for (const d of [-3, -2, -1, 0, 1, 2, 3]) {
      const speed = hz(note) * 2 ** (d * .004) * table.length;
      const phase = (d + 4) ** 2 * 881;
      voice(tones, at, len, gain, .26 * d, t =>
        table[Math.floor(speed * t + phase) & 8191] * min(1, t * 49, (len - t) * 15) * (.71 + .29 * exp(-6 * t)));
    }
  }
  const chords = {
    F: [30, 54, 57, 61, 68], D: [38, 54, 57, 62, 66], A: [33, 52, 57, 61, 64],
    E: [40, 52, 56, 59, 66], B: [35, 54, 59, 62, 69],
  };
  const hook = [[81, 0, 76, 78, 0, 81, 0, 83], [85, 0, 0, 83, 0, 80, 76, 0],
    [78, 0, 73, 0, 76, 0, 81, 0], [78, 76, 74, 0, 69, 0, 0, 0]];
  cues('DAFEBE AEFD AEFD BE DEFD EAEA', chords, (s, b, root, notes, full) => {
    const drop = full || b === 13 || b === 21;
    const end = b >= 22;
    notes.forEach((n, i) => {
      if (drop) {
        for (const off of [0, .75, 1.5]) saw(s + off, n, off === 1.5 ? .45 : .64, .024);
      } else mallet(s + i * .046, n, .115, pan(i), end ? .85 : .53, true);
    });
    const phrase = [3, 0, -1, 1, -1, -1, 0, 1, 2, 3, 0, 1, 2, 3, -1, 1, 3, 1, 2, -1, -1, 0, 1, -1][b];
    if (phrase >= 0) hook[phrase].forEach((n, i) => {
      if (n) mallet(s + i * .25, n, .096, .08, .18, true);
    });
    bass(s, root, end ? 1.7 : .64, .29);
    if (end) return;
    kick(s, drop ? .58 : .4);
    if (b === 5 || b === 15) {
      for (let i = 0; i < 12; i++) {
        mallet(s + i * .125, notes[i % 4] + 12, .052 + i * .004, pan(i), .082);
        clap(s + i * .125, .046 + i * .009);
      }
      return;
    }
    if (b === 0 || b === 19) return;
    bass(s + .76, root, .49, .22);
    bass(s + 1.51, root + 12, .42, .17);
    for (const off of [.5, 1.5]) {
      clap(s + off, .22);
      if (drop) kick(s + off, .39);
    }
    kick(s + 1, .44);
    for (const off of [.25, .75, 1.25, 1.75]) shaker(s + off, .128, -.28, .16);
  });
  return mix(.375, .19, .25, .53);
}

// Glass Dial. Wide rests, paired crystal tones and a syncopated low pulse.
function minimal() {
  const { tones, bass, kick, mallet, mix } = studio();
  const chords = {
    A: [33, 57, 64, 71, 72], G: [31, 55, 62, 69, 71], D: [38, 57, 62, 66, 76],
    E: [40, 59, 64, 67, 74], C: [36, 55, 60, 64, 71],
  };
  cues('AAGEDD ACGD AEGD CE AGDC EDAA', chords, (s, b, root, notes, full) => {
    const last = b === 23;
    bass(s, root, 1.8, .25, last ? .51 : 1.42);
    if (full) {
      kick(s, .28, 62, 1.15, 21);
      bass(s + .75, root + 12, .29, .11, 4);
      bass(s + 1.25, root, .39, .21, 3.8);
    }
    // A single sustained mid-register fifth keeps the spaces between taps alive.
    voice(tones, s, 2.11, .062, -.24, t => sin(tau * hz(notes[1]) * t) *
      min(1, t * 4, (2.11 - t) * 5) * (.74 + .26 * sin(PI * t)));
    if (last || b === 6 || b === 16 || b === 21) {
      notes.forEach((n, i) => mallet(s + i * .022, n, .089, pan(i), .55, true));
    } else {
      mallet(s + .014, notes[b % 2], .121, -.32, .27, true);
    }
    if (last) return;
    if (b % 4 !== 3) mallet(s + .375, notes[2], .083, .39, .24, true);
    if (full || b === 5 || b === 15) {
      mallet(s + .875, notes[3], .069, -.4, .14, true);
      mallet(s + 1.125, notes[1], .077, .33, .096, true);
      if (b % 2 === 0) mallet(s + 1.625, notes[2] + 12, .043, .46, .156, true);
    } else if (b % 2) mallet(s + 1, notes[3], .078, .31, .41, true);
  });
  return mix(.25, .24, .43);
}

// First Light. Long string swells, staggered low drums, then a climbing ostinato.
function cinematic() {
  const { tones, rhythm, noise, bass, kick, mallet, mix } = studio();
  const chords = {
    G: [31, 50, 55, 58, 62, 69], E: [39, 51, 55, 58, 65, 70],
    B: [34, 53, 58, 62, 65, 72], F: [29, 53, 57, 60, 65, 67], C: [36, 51, 55, 60, 63, 67],
    R: [34, 53, 58, 62, 65, 70],
  };
  function strings(at: number, note: number, len: number, level: number, p: number, attack: number) {
    const w = tau * hz(note);
    voice(tones, at, len, level, p, t => {
      const x = t * w + .14 * sin(31 * t + note);
      const env = min(1, t / attack, (len - t) * 2.9);
      return env * (.63 * sin(x * .996) + .53 * sin(x * 1.003) + .34 * sin(2 * x) +
        .21 * sin(3.002 * x) + .11 * sin(3.992 * x));
    });
  }
  function impact(at: number, gain: number) {
    kick(at, .58 * gain, 47, 1.4, 4.2);
    kick(at + .047, .21 * gain, 80, 1, 6);
    let lp = 0;
    voice(rhythm, at, 1.53, .34 * gain, .14, t => {
      lp += .27 * (noise() - lp);
      return lp * exp(-3.6 * t);
    });
  }
  for (const end of [12, 32, 42]) {
    const len = end === 12 ? 3.9 : 1.86;
    let lp = 0;
    voice(tones, end - len, len, .17, -.15, t => {
      const u = t / len;
      lp += (.015 + .25 * u) * (noise() - lp);
      return u ** 3 * (lp + .3 * sin(tau * 116.54 * (t + t * u)));
    });
  }
  cues('GGEECF BEGF BECF GE BFGE FRRR', chords, (s, b, root, notes, full) => {
    const hit = b === 6 || b === 16 || b === 21;
    if (b >= 22) return;
    const len = b === 21 ? 6 : 2.39;
    notes.forEach((n, i) => {
      strings(s + i * .011, n, len - i * .011, full || hit ? .092 : .066, pan(i), hit ? .076 : .71);
      if (full && i < 3) strings(s + .02, n + 12, 2.29, .046, -pan(i), .39);
    });
    bass(s, root, len - .24, .224, b === 21 ? .36 : .55);
    if (hit) impact(s, 1);
    else if (full || b === 2 || b === 5) impact(s, .54);
    if (b === 21) {
      [58, 65, 70, 74, 77, 82].forEach((n, i) => mallet(s + .5 * i, n, .077, pan(i), .77));
    } else if (full || b === 4 || b === 5 || b === 15) {
      const part = b === 5 || b === 15 ? [0, 2, 1, 3, 2, 4, 3, 4] : [0, 2, 1, 3];
      part.forEach((k, i) => strings(s + i * 2 / part.length, notes[k] + 12, .41, .092, pan(i), .03));
      if (full) kick(s + 1, .31, 68, .85, 6);
    } else {
      mallet(s, notes[3], .1, -.21, .76);
      mallet(s + 1, notes[4], .081, .23, .61);
    }
  });
  return mix(.5, .12, .61);
}

// Pocket Parade. Short strummed strings made with a Karplus–Strong delay line,
// answered by tuned wooden bars, handclaps and a bouncing pizzicato bass.
function indie() {
  const { tones, noise, bass, clap, shaker, mallet, kick, mix } = studio();
  function string(at: number, note: number, len: number, gain: number, p: number) {
    // The two-point bridge filter absorbs treble and adds half a sample of delay.
    const period = rate / hz(note) - .5;
    const line = Float32Array.from({ length: Math.floor(period) }, noise);
    const fraction = period - line.length;
    let i = 0, last = 0, bridge = 0, highpass = 0, body = 0;
    voice(tones, at, len, gain, p, t => {
      const current = line[i];
      const next = current + (last - current) * fraction;
      line[i] = .496 * (next + bridge);
      bridge = next;
      last = current;
      i = (i + 1) % line.length;
      body += .24 * (next - body);
      highpass += .036 * (body - highpass);
      return (body - highpass) * exp(-t * 2.9) * min(1, t * 110);
    });
  }
  const chords = {
    C: [36, 55, 60, 64, 67], A: [33, 57, 60, 64, 69], F: [29, 57, 60, 65, 69],
    G: [31, 55, 59, 62, 67], D: [38, 57, 62, 65, 69],
  };
  const parts = [
    [2, 0, 1, -1, 2, -1, 3, -1], [1, -1, 0, 2, -1, 1, -1, 0],
    [3, -1, 2, -1, 1, 2, -1, 0], [1, 2, -1, 3, -1, -1, 1, -1],
  ];
  cues('CAFGDG CFAG CDAG FG CFDG FCGC', chords, (s, b, root, notes, full) => {
    const last = b === 23;
    for (const off of last ? [0] : full ? [0, .29, .78, 1.28, 1.5, 1.78] : [0, .79, 1.5]) {
      const up = off % .5 > .1;
      notes.forEach((n, i) => string(s + off + (up ? 3 - i : i) * .009, n,
        up ? .19 : .6, up ? .119 : .19, up ? .46 : -.38));
    }
    bass(s, root + 12, .79, .245, 3.1);
    if (last) {
      [67, 72, 76, 79].forEach((n, i) => mallet(s + .067 * i, n, .105, pan(i), .57));
      return;
    }
    bass(s + 1, root + 7, .63, .205, 3);
    if (b !== 5 && b !== 20) kick(s, .32, 73, .77, 19);
    if (full || b === 2 || b === 3 || b === 21) {
      clap(s + .5, .23);
      clap(s + 1.5, .23);
      kick(s + 1, .27, 76, .62, 18);
      for (let j = 0; j < 4; j++) shaker(s + j * .5 + .28, .11, .23, .16);
    }
    if (b === 5 || b === 15) {
      for (let i = 0; i < 6; i++) clap(s + .25 * i, .1 + .026 * i);
    } else {
      parts[b % 4].forEach((k, i) => {
        if (k >= 0 && (full || i % 2 === 0 || b === 0)) {
          mallet(s + .25 * i + (i % 2 ? .025 : 0), notes[k] + 12, .13, pan(i) * .61, .126);
        }
      });
    }
  });
  return mix(.25, .081, .34);
}

export const tracks = [
  { id: 'lofi', title: 'Window Seat', bpm: 90, render: lofi, fx: .66 },
  { id: 'pop', title: 'Prism Run', bpm: 120, render: pop, fx: 1.11 },
  { id: 'minimal', title: 'Glass Dial', bpm: 120, render: minimal, fx: .47 },
  { id: 'cinematic', title: 'First Light', bpm: 60, render: cinematic, fx: .84 },
  { id: 'indie', title: 'Pocket Parade', bpm: 120, render: indie, fx: .79 },
];
