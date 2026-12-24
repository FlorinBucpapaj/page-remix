"""The narration of the Live fact-check recording: every line of listen-script.json in the open Kokoro-82M
voice (Apache-2.0), as one 48 kHz WAV and the time each line is said.
Usage: python listen-voice.py kokoro.onnx voices.bin out.wav out.json   (pip install kokoro-onnx soundfile scipy)"""
import json, os, sys
import numpy as np, soundfile as sf
from scipy.signal import resample_poly
from kokoro_onnx import Kokoro
script = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'listen-script.json'), encoding='utf8'))
k = Kokoro(sys.argv[1], sys.argv[2])
parts, times, at = [np.zeros(int(48000 * .8))], [], .8
for line in script['lines']:
    a, sr = k.create(line['text'], voice=script['voice'], speed=script['speed'], lang='en-us')
    a = np.trim_zeros(np.where(np.abs(a) < .004, 0, a))
    a = resample_poly(a, 48000, sr)
    times.append({'start': round(at, 3), 'end': round(at + len(a) / 48000, 3)})
    parts += [a, np.zeros(int(48000 * line['pause']))]
    at += (len(a) + len(parts[-1])) / 48000
parts.append(np.zeros(int(48000 * script['tail'])))
out = np.concatenate(parts)
out = .8 * out / np.abs(out).max()
sf.write(sys.argv[3], out.astype(np.float32), 48000, subtype='PCM_16')
json.dump({'duration': round(len(out) / 48000, 3), 'lines': times}, open(sys.argv[4], 'w'), indent=1)
print('speech ends', times[-1]['end'], 'total', round(len(out) / 48000, 2), 'words', sum(len(l['text'].split()) for l in script['lines']))
