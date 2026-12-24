"""Original score and effects for the promo, synthesised from scratch (no samples).
Usage: python scripts/promo/music.py out.wav voice.wav   Beats match film.js: 112.5 BPM, 136 beats.
voice.wav is the spoken line from voice-line.py (0.5 s of silence first)."""
import sys
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile

SR, BEAT, BEATS, TAIL = 48000, 32 / 60, 136, 0.0
N = int(SR * (BEATS * BEAT + TAIL))
rng = np.random.default_rng(7)
TAU = 2 * np.pi
hz = lambda m: 440 * 2 ** ((m - 69) / 12)
T = lambda sec: np.arange(int(SR * sec)) / SR
noise = lambda n: rng.uniform(-1, 1, n)

def filt(x, kind, f, order=2):
    return sosfilt(butter(order, np.asarray(f) / (SR / 2), kind, output='sos'), x)

def bus(): return np.zeros((N, 2))

def put(b, beat, x, gain=1.0, pan=0.0):
    i = int(round(beat * BEAT * SR))
    if i >= N or i < 0: return
    x = x[:N - i] * gain
    f = min(len(x), 96)
    x = x.copy(); x[-f:] *= np.linspace(1, 0, f)
    a = (pan + 1) * np.pi / 4
    b[i:i + len(x), 0] += x * np.cos(a) * 1.414
    b[i:i + len(x), 1] += x * np.sin(a) * 1.414

def saw(f, t, ph=0.0):
    """Band-limited saw by summed harmonics."""
    out = np.zeros_like(t)
    for k in range(1, max(2, min(40, int(9000 / f)))):
        out += np.sin(TAU * f * k * t + ph * k) / k
    return out * .6

# ---- drums
def kick():
    t = T(.42)
    return np.tanh(1.7 * np.sin(TAU * (47 * t + 6.2 * (1 - np.exp(-t * 34)))) * np.exp(-t * 8.5)) + .25 * noise(len(t)) * np.exp(-t * 420)
def clap():
    t = T(.3); e = sum(np.exp(-np.clip(t - d, 0, None) * 210) * (t >= d) for d in (0, .011, .022)) * .5 + np.exp(-np.clip(t - .03, 0, None) * 19) * (t >= .03)
    return filt(noise(len(t)), 'band', [900, 5200]) * e
def hat(d): 
    t = T(d * 3); return filt(noise(len(t)), 'high', 7600, 4) * np.exp(-t / d * 1.6)
def shake():
    t = T(.09); return filt(noise(len(t)), 'band', [4800, 9800]) * np.sin(np.pi * np.clip(t / .09, 0, 1)) ** 2
def tom(m):
    t = T(.35); return np.sin(TAU * (hz(m) * t + 1.6 * (1 - np.exp(-t * 26)))) * np.exp(-t * 9)
KICK, CLAP = kick(), clap()

# ---- instruments
def bass(m, beats, bright=1.0):
    t = T(beats * BEAT * .98); f = hz(m)
    raw = saw(f, t) + .5 * np.sign(np.sin(TAU * f * t)) * .5
    lo, hi = filt(raw, 'low', 240), filt(raw, 'low', 1300)
    e = np.exp(-t * 11) * bright
    return np.tanh(1.3 * (lo * (1 - e) + hi * e + .55 * np.sin(TAU * f * t))) * np.minimum(1, t * 300) * np.exp(-t * 1.6)
def stab(notes, beats, cut):
    t = T(beats * BEAT + .16); x = np.zeros((len(t), 2))
    for n in notes:
        for det, p in ((-.09, -.7), (.0, .1), (.08, .7)):
            s = saw(hz(n + det), t, rng.uniform(0, 6))
            x[:, 0] += s * (1 - p) * .5; x[:, 1] += s * (1 + p) * .5
    env = np.minimum(1, t * 260) * np.exp(-np.clip(t - beats * BEAT * .55, 0, None) * 22)
    e = np.exp(-t * 9)[:, None]
    a = np.stack([filt(x[:, c], 'low', cut) for c in (0, 1)], 1); d = np.stack([filt(x[:, c], 'low', cut * .35) for c in (0, 1)], 1)
    return (a * e + d * (1 - e)) * env[:, None] / len(notes)
def keys(m, dur, bell=1.0):
    t = T(dur); f = hz(m)
    return (np.sin(TAU * f * t + (1.5 * bell * np.exp(-t * 14) + .25) * np.sin(TAU * f * 2 * t)) + .2 * np.sin(TAU * f * 4.01 * t) * np.exp(-t * 26)) * np.minimum(1, t * 500) * np.exp(-t * 4.2 / dur * 1.1)
def pad(notes, beats):
    t = T(beats * BEAT + .5); x = np.zeros((len(t), 2))
    for n in notes:
        for c, det in ((0, -.06), (1, .06)): x[:, c] += saw(hz(n + det), t, rng.uniform(0, 6))
    e = np.minimum(1, t * 3) * np.clip((t[-1] - t) / .5, 0, 1)
    return np.stack([filt(x[:, c], 'low', 1100) for c in (0, 1)], 1) * e[:, None] / len(notes)
def put2(b, beat, x, g):
    i = int(round(beat * BEAT * SR)); 
    if i < N: x = x[:N - i]; b[i:i + len(x)] += x * g

drums, low, chords, lead, fx, wet = (bus() for _ in range(6))
SW = .06 # swing on the off sixteenths
sixteenth = lambda bar, k: bar * 4 + k / 4 + (SW if k % 2 else 0)
# Dm9 | G13 | Cmaj9 | Am9, then a lift
PROG = [([62, 65, 69, 72, 76], 38), ([59, 65, 69, 74, 76], 43), ([60, 64, 67, 71, 74], 36), ([57, 60, 64, 67, 71], 45)]
LIFT = [([57, 60, 64, 65, 72], 41), ([59, 62, 67, 69, 74], 43), ([60, 64, 67, 71, 74], 40), ([57, 60, 64, 67, 71], 45)]

def level(beat):
    """0 silent, 1 filtered intro, 2 groove, 3 full, 4 break, 5 build, 6 held breath, 7 half-time under the voice."""
    for end, lv in ((5.5, 1), (6, 0), (23, 2), (52.5, 3), (69, 7), (79.5, 2), (91, 4), (103.5, 5), (104, 0), (110, 3), (113, 6), (132, 3)):
        if beat < end: return lv
    return 0
STAMPS = (6, 39, 104)
MAIN = {0: (0, .62), 3: (0, .22), 6: (12, .3), 7: (0, .24), 10: (7, .4), 12: (10, .22), 14: (12, .4)}
SYNC = {0: (0, .4), 3: (0, .2), 5: (12, .22), 8: (7, .34), 11: (5, .3), 14: (10, .34)}   # Twitch
WALK = {0: (0, .9), 6: (7, .4), 8: (12, .5), 11: (10, .2), 12: (7, .5)}                    # Hacker News, reading log

for bar in range(34):
    notes, root = (LIFT if bar in (6, 7, 8, 11, 12, 26, 27, 30, 31) else PROG)[bar % 4]
    deep = root - (12 if root > 42 else 0)
    for k in range(16):
        at = sixteenth(bar, k); b = bar * 4 + k / 4; lv = level(b)
        if lv in (2, 3) and k % 4 == 0: put(drums, at, KICK, .4 if b in STAMPS else .74)
        if lv == 3 and k == 15 and bar % 2: put(drums, at, KICK, .34)
        if lv in (2, 3) and k in (4, 12): put(drums, at, CLAP, .5, .05)
        if lv in (2, 3) and (k % 2 == 0 or lv == 3 and bar % 2): put(drums, at, hat(.10 if k % 4 == 2 else .028), .22 if k % 4 == 2 else .12 + .04 * rng.random(), .25)
        if lv in (1, 3) and k % 2 == 0: put(drums, at, shake(), .10, -.4)
        if lv == 7:   # room for the voice: no hats or claps until it has finished
            if k in (0, 10): put(drums, at, KICK, .42 if k == 0 else .26)
            if b >= 63 and k == 8: put(drums, at, CLAP, .34, .05)
            if b >= 63 and k % 4 == 2: put(drums, at, hat(.05), .13, .25)
        if lv == 5:
            grow = np.clip((b - 91) / 12.5, 0, 1)
            if k % 4 == 0: put(drums, at, KICK, .32 + .3 * grow)
            if k % 2 == 0: put(drums, at, hat(.025), .08 + .1 * grow, .2)
            if b >= 100 and (k % 2 == 0 or b >= 102): put(drums, at, CLAP, .1 + .28 * (b - 100) / 3.5)
        pat = SYNC if 11 <= b < 34 else WALK if 44 <= b < 52.5 or 69 <= b < 79.5 else MAIN
        if lv in (2, 3) and k in pat: put(low, at, bass(deep + pat[k][0], pat[k][1]), .5)
        if lv == 5 and k in (0, 8): put(low, at, bass(deep, 1.6, .4), .33)
        if lv in (1, 7) and k == 0: put(low, at, bass(deep, 3.2, .15), .3)
        rhythm = {2: .5, 5: .3, 8: .3, 11: .55} if bar % 2 == 0 else {0: .3, 3: .5, 6: .3, 10: .6, 14: .25}
        if 11 <= b < 34: rhythm = {0: .4, 6: .3, 9: .5} if bar % 2 == 0 else {2: .3, 8: .4, 14: .3}
        if lv == 7: rhythm = {0: 1.6, 10: .8}
        if k in rhythm and lv in (1, 2, 3, 5, 7):
            cut = {1: 500 + 260 * b, 2: 2700, 3: 3900, 5: 700 + 230 * max(0, b - 91), 7: 1100}[lv]
            s = stab(notes, rhythm[k], cut); g = {1: .5, 2: .55, 3: .6, 5: .42, 7: .5}[lv]
            put2(chords, at, s, g); put2(wet, at, s, g * .26)
    if level(bar * 4 + 1) in (4, 6, 7):
        p = pad([n - 12 for n in notes[:3]] + notes[2:], 4)
        put2(chords, bar * 4, p, .16); put2(wet, bar * 4, p, .1)

p = pad([57, 60, 64, 67, 71], 3); put2(chords, 110, p, .34); put2(wet, 110, p, .12)   # the switch is off
# Hook: held back for GitHub, the reading log (softly), the AI result and the close.
HOOK = [(0, 81), (1.5, 79), (2, 76), (3, 74), (3.75, 76), (5, 79), (5.5, 81), (6.5, 84), (7, 83)]
HOOK2 = [(0, 81), (1.5, 79), (2, 76), (3, 72), (4, 74), (5.5, 71), (6, 72), (7, 76)]
for start, phrase, g in ((36, HOOK, .16), (72, [(o, m - 12) for o, m in HOOK2], .15), (104, HOOK, .22), (116, HOOK2, .17), (124, HOOK, .21)):
    for o, m in phrase:
        if level(start + o) in (2, 3):
            x = keys(m, .5); put(lead, start + o, x, g, .15); put(lead, start + o, keys(m - 12, .5), g * .5, -.25)
# the break: soft arpeggio under the typing
for i in range(23):
    n = PROG[(20 + i // 8) % 4][0]
    x = keys(n[[0, 2, 4, 3, 1, 2, 4, 3][i % 8]] + 12, .7, .5); put(lead, 80 + i / 2, x, .1, .35 * np.sin(i)); put(wet, 80 + i / 2, x, .05)

# ---- effects, on the picture
def click(b, g=1): 
    t = T(.05); put(fx, b, np.sin(TAU * 1450 * t) * np.exp(-t * 170) + .5 * noise(len(t)) * np.exp(-t * 420), .3 * g); put(fx, b + .09, np.sin(TAU * 2150 * t) * np.exp(-t * 230), .15 * g)
def snip(b, g=1, pan=0.0):
    t = T(.07); x = filt(noise(len(t)), 'band', [2600, 9000]); put(fx, b, x * (np.exp(-t * 130) + np.exp(-np.clip(t - .032, 0, None) * 160) * (t > .032)), .32 * g, pan)
def swish(b, beats=.9, g=1, up=True):
    t = T(beats * BEAT); u = t / t[-1]; x = noise(len(t))
    a, c = filt(x, 'band', [500, 1700]), filt(x, 'band', [2200, 7000])
    m = u if up else 1 - u
    put(fx, b, (a * (1 - m) + c * m) * np.sin(np.pi * u) ** 1.5, .22 * g, 0)
def thud(b, g=1, pan=0.0):
    t = T(.2); put(fx, b, np.sin(TAU * (70 * t + 1.6 * (1 - np.exp(-t * 40)))) * np.exp(-t * 22) + .3 * filt(noise(len(t)), 'low', 900) * np.exp(-t * 55), .32 * g, pan)
def pop(b, m, g=1): 
    t = T(.14); put(fx, b, np.sin(TAU * (hz(m) * t + .5 * hz(m) / 30 * t * t * 40)) * np.exp(-t * 30), .28 * g)
def stamp(b):
    t = T(.25); put(fx, b, np.tanh(2 * np.sin(TAU * (135 * t + 2.4 * (1 - np.exp(-t * 60)))) * np.exp(-t * 17)) + .5 * filt(noise(len(t)), 'band', [700, 4200]) * np.exp(-t * 60), .34)
def riser(a, b, g):
    t = T((b - a) * BEAT); u = t / t[-1]; x = noise(len(t)); y = np.zeros(len(t))
    for i, f in enumerate((420, 850, 1700, 3100, 5200)): y += filt(x, 'band', [f, f * 1.9]) * np.clip(1 - np.abs(u * 4 - i), 0, 1)
    put(fx, a, y * u ** 1.6, g)

def swipe(b, g=1.0):
    """Air that crosses the room with the card."""
    t = T(.62); u = t / t[-1]; x = filt(noise(len(t)), 'band', [350, 3200]) * np.sin(np.pi * u) ** 2
    i = int(b * BEAT * SR); n = min(len(t), N - i)
    for c, p in enumerate((u, 1 - u)): fx[i:i + n, c] += (.2 * g * x * np.sqrt(.25 + .75 * p))[:n]

riser(2.5, 5.9, .2); riser(97, 103.9, .22); riser(111.4, 113, .13)
for b in (6, 39, 56.5, 78.9, 83.95, 89.5, 95.8, 99, 101, 110, 113): click(b)
for b in (24.5, 27.4, 29.9): click(b, .55)
for b in STAMPS: stamp(b + .02)
for b in (11, 34, 43, 52, 69): swipe(b + .87); snip(b + .72, .3, .6); thud(b + 2.12, .3); put(fx, b + 2.12, keys(62 if b % 2 else 69, .3, .4), .1)
swipe(64.35, .7); swipe(66.55, .7)
for b in (79.6, 115.8, 123.8): swish(b, 1.0, .9)
for i in range(6): snip(6.35 + i * .125, .9, -.5 + i * .2); thud(7.5 + i * .13, .5, -.5 + i * .2)
swish(8.1, .9, .5)
# Twitch: the preview opens, then three colours of the same instrument
click(17, .4); pop(17.78, 76, .8); pop(17.9, 83, .6)
for i, m in enumerate((76, 79, 83, 88, 91)): put(fx, 25.5 + i * .11, keys(m, .35, 1.2), .15, -.5 + i * .25)
for m in (84, 88, 91): put(fx, 28.2, keys(m, .8, .35), .1, (m - 87) * .1); put(wet, 28.2, keys(m, .8, .35), .1)
for i, m in enumerate((57, 45)): put(fx, 30.7 + i * .25, keys(m, .5, 1.6), .3)
put(fx, 30.95, tom(38), .4)
for i, d in enumerate((0, .15, .3)): snip(39.35 + d, 1); thud(40.35 + d, .8, -.3)
swish(40.15, .9, .5)
snip(48, 1.1); pop(48.05, 74)
for i in range(3): thud(49.1 + i * .1, .35, i * .2)
pop(64.12, 79, .8)
for i, m in enumerate((86, 84, 81, 79, 77, 76, 74)): pop(75.2 + i * .33, m, .4)
swish(82.6, 1.6, .6); swish(89.5, 1, .4); swish(101.2, 1.5, .6, False)
# keystrokes follow the letters on screen
for i in range(73):
    if 'Hide the citation numbers, the tabs and the top bar. I just want to read.'[i] == ' ' and i % 2: continue
    t = T(.03); put(fx, 84.2 + (i + .5) / 73 * 4.6, filt(noise(len(t)), 'band', [1300 + 600 * rng.random(), 4200]) * np.exp(-t * 230), .15 + .07 * rng.random(), -.1 + .3 * rng.random())
pop(89.55, 79, .7); pop(94, 76, .9); pop(94.12, 83, .9)
for i in range(16): snip(104.35 + rng.random() * 1.5, .32, rng.uniform(-.7, .4))
for i in range(3): snip(104.3 + i * .12, .9, -.4 + i * .4); thud(105.45 + i * .15, .7)
swish(110, 1.2, .8); snip(113.3, .9); snip(113.42, .7); thud(114.4, .7)
for b, p in ((116.4, -.3), (118, 0), (120, .3)): swish(b - .3, .5, .6); stamp(b + .16)
for i in range(3): snip(123.3 + i * .12, .5, -.4 + i * .4)
# frame, teal ribbon, orange ribbon, arrowhead
for at, m in ((124.8, 62), (125.5, 69), (125.75, 74), (126.08, 81)):
    x = keys(m, .6); put(fx, at, x, .24); put(wet, at, x, .1); thud(at + .05, .35)
swipe(123.95, .7); swipe(124.45, .6)
swish(126.6, .7, .4); pop(128.6, 76, .8)

# last chord rings out
for n in (50, 57, 62, 65, 69, 76): 
    x = keys(n, 2.1, .6); put(lead, 132, x, .13, rng.uniform(-.5, .5)); put(wet, 132, x, .1)
put(drums, 132, KICK, .74); put(low, 132, bass(38, 3.6, .3), .5)

# ---- mix
t = np.arange(N) / SR; beat = t / BEAT
duck = np.ones(N)
for k in range(BEATS + 1):
    if level(k) in (2, 3, 5) or k == 132:
        d = beat - k; m = (d >= 0) & (d < 1); duck[m] = np.minimum(duck[m], 1 - .58 * np.exp(-d[m] * 5.2))
ir_t = T(1.5); ir = np.stack([filt(noise(len(ir_t)), 'band', [350, 6500]) for _ in (0, 1)], 1) * np.exp(-ir_t * 6.5)[:, None]
rev = np.stack([fftconvolve(wet[:, c] + lead[:, c] * .3 + fx[:, c] * .05, ir[:, c])[:N] for c in (0, 1)], 1) * .036
mid = rev.mean(axis=1, keepdims=True); rev = mid + .65 * (rev - mid)
delay = int(.75 * BEAT * SR); echo = np.zeros_like(lead)
for r, g in ((1, .3), (2, .13)): echo[delay * r:] += (lead[:-delay * r] * g)[:, ::-1 if r % 2 else 1]
air = np.stack([filt(drums[:, c], 'high', 4500) for c in (0, 1)], 1)
bright = np.stack([filt(chords[:, c], 'high', 900) for c in (0, 1)], 1)
mix = drums * .8 + air * .6 + low * .34 * duck[:, None] + (chords * 2.1 + bright * 1.9 + rev * 1.1 + lead * 1.7 + echo) * (.35 + .65 * duck)[:, None] + fx * 1.6
mix = np.stack([filt(mix[:, c], 'high', 32) for c in (0, 1)], 1)
# The spoken line sits dry in the middle; the music steps back 9 dB for it.
if len(sys.argv) > 2:
    said = wavfile.read(sys.argv[2])[1][24000:] / 32768
    said = said[:int(np.nonzero(np.abs(said) > .01)[0][-1]) + 2400]
    a = (56.5 + 750 / (BEAT * 1000)) * BEAT; z = a + len(said) / SR
    mix *= 10 ** (-9 * np.interp(t, [a - .15, a, z, z + .4], [0, 1, 1, 0]) / 20)[:, None]
    i = int(a * SR); mix[i:i + len(said)] += 1.6 * filt(said, 'high', 90)[:, None]
mix = np.tanh(mix * 1.15) / 1.15
fade = np.clip((BEATS - beat) / 1.6, 0, 1); mix *= fade[:, None]
mix *= .66 / np.abs(mix).max()  # about -14 LUFS, the level web players aim for
wavfile.write(sys.argv[1], SR, (mix * 32767).astype(np.int16))
for name, b in dict(drums=drums, low=low, chords=chords, lead=lead, fx=fx, rev=rev).items(): print(name, 'rms %.3f peak %.2f' % (np.sqrt((b ** 2).mean()), np.abs(b).max()))

spec = np.abs(np.fft.rfft(mix.sum(1))) ** 2; f = np.fft.rfftfreq(len(mix), 1 / SR)
print('octaves dB', {int(c): round(10 * np.log10(spec[(f > c / 1.41) & (f < c * 1.41)].sum() / spec.sum()), 1) for c in (40, 80, 160, 320, 640, 1280, 2560, 5120, 10240)})
