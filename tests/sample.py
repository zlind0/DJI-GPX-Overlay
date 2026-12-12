"""Run from the workspace root with python3 -B tests/sample.py."""
import tempfile
import sys
from pathlib import Path

sys.path.insert(0, 'src-tauri')
from backend import probe, track, map_data, province, formula, encode

video = next(Path('.').glob('DJI_*.MP4'))
clip = probe(str(video))
assert clip['start'] == 1796278903
points = track(next(Path('.').glob('*.gpx')), [clip])
assert next(p[0] for p in points if p[0] >= clip['start']) == clip['start'] + 38
files = [str(p) for p in Path('.').glob('*.pbf')]
with tempfile.TemporaryDirectory() as cache:
    ways, places = map_data(files, points, cache)
    assert len(list(Path(cache).glob('*.json'))) == 1
    assert map_data(files, points, cache) == [ways, places]
assert any(w[5]=='G237' for w in ways)
assert any(w[5]=='G56' and w[0]=='motorway' for w in ways)
assert any(p[1]=='汪口' for p in places)
assert province('anhui-261211.osm.pbf')=='皖'
assert province('jiangxi-261211.osm.pbf')=='赣'
parts = [dict(clip, offset=t, length=1.5) for t in [40.5, 80]]
args = encode(parts, 'unused-output.mp4', 'libx264', 'b:v', '10M', '-preset fast', 10)
assert args.count('-ss') == 2 and '-b:v' in args
assert 'concat=n=2' in args[args.index('-filter_complex')+1]
assert formula('max(0,v*1.05-1)')[600] == 62
try:
    formula('open("test")')
except ValueError:
    pass
else:
    raise AssertionError('Invalid speed formula accepted')
print('Sample data, road extraction, speed function and export arguments OK')
