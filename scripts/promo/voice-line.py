"""The spoken line, from the open Kokoro-82M voice model (Apache-2.0), as a 48 kHz WAV with lead-in.
Usage: python voice-line.py kokoro.onnx voices.bin out.wav   (pip install kokoro-onnx soundfile scipy)"""
import sys
import numpy as np, soundfile as sf
from scipy.signal import resample_poly
from kokoro_onnx import Kokoro
k = Kokoro(sys.argv[1], sys.argv[2])
a, sr = k.create('Um... how do honey bees make honey?', voice='af_heart', speed=.95, lang='en-us')
a = np.trim_zeros(np.where(np.abs(a) < .004, 0, a))
a = resample_poly(a, 48000, sr)
a = .7 * a / np.abs(a).max()
sf.write(sys.argv[3], np.concatenate([np.zeros(24000), a, np.zeros(96000)]).astype(np.float32), 48000, subtype='PCM_16')
print('speech', round(len(a) / 48000, 2), 's after 0.5 s')
