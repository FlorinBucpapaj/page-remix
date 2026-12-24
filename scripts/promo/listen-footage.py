"""The picture of the Live fact-check recording: public-domain NASA footage cut to the narration.
Only the seconds used are read from NASA's 4K files. Credit: NASA (Johnson Space Center); NASA/JPL-Caltech.
Usage: python listen-footage.py times.json narration.wav workdir   -> workdir/source-4k.mp4, source-1080p.mp4"""
import json, os, subprocess as sp, sys
from concurrent.futures import ThreadPoolExecutor
times, wav, work = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
A = 'https://images-assets.nasa.gov/video/'
E = 'jsc2021m000138_4K_Earth_Views_Extended_Cut_for_Earth_Day_%202021_210422-4KMP4'
C = '20190530-SPITZRf-0001-Stars%20of%20Cephus'
EARTH, STARS = f'{A}{E}/{E}~orig.mp4', f'{A}{C}/{C}~orig.mp4'
# black bars above and below the Earth footage, and a caption at the bottom of the stars, are cropped away
CROP = {EARTH: 'crop=iw*.9375:ih*.9375', STARS: 'crop=iw*.88:ih*.88:iw*.06:0'}
# line of the narration the shot starts with, source, second in it, speed
SHOTS = [
    (0, EARTH, 1995, 2),   # the station over a hurricane
    (1, STARS, 9.8, 1),    # stars and dust in the Milky Way
    (3, EARTH, 1770, 2),   # solar panel over the ocean
    (4, EARTH, 1290, 2),   # desert
    (6, EARTH, 560, 2),    # ocean and the edge of the Earth
    (7, EARTH, 2890, 2),
    (8, EARTH, 1040, 2),   # coast
    (9, EARTH, 850, 2),
    (11, EARTH, 150, 2),   # mountains
    (12, EARTH, 1690, 2),  # storm clouds
    (13, EARTH, 3040, 2),
]
starts = [0] + [times['lines'][s[0]]['start'] - .2 for s in SHOTS[1:]] + [times['duration']]
frames = [round(t * 30) for t in starts]
def cut(i):
    _, src, at, speed = SHOTS[i]
    n = frames[i + 1] - frames[i]
    out = os.path.join(work, f'shot-{i:02}.mp4')
    sp.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(at), '-t', str(n / 30 * speed + 1), '-i', src, '-an', '-vf',
            f'setpts=(PTS-STARTPTS)/{speed},fps=30,{CROP[src]},scale=3840:2160:flags=lanczos,setsar=1,format=yuv420p', '-frames:v', str(n),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-g', '30', out], check=True)
    return out
with ThreadPoolExecutor(4) as p: files = list(p.map(cut, range(len(SHOTS))))
listing = os.path.join(work, 'shots.txt')
open(listing, 'w').write(''.join(f"file '{os.path.basename(f)}'\n" for f in files))
base = ['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-i', listing, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart']
sp.run(base + ['-c:v', 'copy', os.path.join(work, 'source-4k.mp4')], check=True)
sp.run(base + ['-vf', 'scale=1920:-2', '-c:v', 'libx264', '-crf', '15', '-preset', 'fast', '-g', '30', os.path.join(work, 'source-1080p.mp4')], check=True)
