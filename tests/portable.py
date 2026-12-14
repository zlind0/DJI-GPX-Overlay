"""Exercise the shipped backend with only Windows system tools on PATH."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sys


def smoke_test(folder):
    runtime = folder / 'runtime'
    env = dict(os.environ, PATH=os.path.join(os.environ['SystemRoot'], 'System32'))
    backend = (Path(__file__).resolve().parents[1] / 'src-tauri/backend.py').read_text('utf8')

    def compute(op, **data):
        result = subprocess.check_output(
            [runtime / 'python.exe', '-X', 'utf8', '-B', '-c', backend],
            input=json.dumps([op, data], ensure_ascii=False).encode(),
            cwd=folder, env=env)
        return json.loads(result)

    with tempfile.TemporaryDirectory(prefix='Road HUD 测试') as temp:
        root = Path(temp)
        video = str(root / 'DJI_20260101120000_测试.mp4')
        subprocess.run([runtime / 'ffmpeg.exe', '-v', 'error', '-f', 'lavfi',
                        '-i', 'color=size=64x64:rate=1', '-frames:v', '1',
                        '-c:v', 'libx264', video], cwd=folder, env=env, check=True)
        clip = compute('probe', path=video)
        assert clip['w'] == 64
        args = compute('encode', parts=[dict(clip, offset=0, length=1)],
                       out=str(root / '输出.mp4'), codec='libx264', mode='crf',
                       value='20', extra='', hz=1)
        assert Path(args[0]) == runtime / 'ffmpeg.exe'
        png = subprocess.check_output([runtime / 'ffmpeg.exe', '-v', 'error', '-i', video,
                                       '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-'],
                                      cwd=folder, env=env)
        subprocess.run(args, input=png, cwd=folder, env=env, check=True)
        assert compute('probe', path=args[-1])['audio']
        gpx = root / '样本.gpx'
        gpx.write_text('<gpx><trkpt lon="118" lat="30"><time>2026-01-01T04:00:00Z</time></trkpt></gpx>', 'utf8')
        osm = root / 'anhui-test.osm'
        osm.write_text("""<osm version="0.6">
          <node id="1" lon="118" lat="30"><tag k="place" v="town"/><tag k="name" v="测试镇"/></node>
          <node id="2" lon="118.001" lat="30"/>
          <way id="3"><nd ref="1"/><nd ref="2"/><tag k="highway" v="primary"/><tag k="ref" v="G237"/></way>
        </osm>""", 'utf8')
        _, roads, count, places, _ = compute('load', clips=[clip], gpx=str(gpx), files=[str(osm)])
        assert count == 1 and roads[0][-2:] == ['G237', '皖'] and places[0][1] == '测试镇'
    print('Portable video and map checks passed')


if __name__ == '__main__':
    smoke_test(Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1] / 'dist/Road HUD')
