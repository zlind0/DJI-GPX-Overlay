import sys
import subprocess
from unittest.mock import patch
sys.path.insert(0,'src-tauri')
from backend import encoders,encoder_catalog

catalog=list(encoder_catalog())
assert len({family for family,fmt,codec in catalog if fmt=='AV1'})==5
for suffix in ['nvenc','qsv','amf','videotoolbox']:
    assert all(any(codec==fmt+'_'+suffix for _,_,codec in catalog)
               for fmt in ('h264','hevc','av1'))

def fake_run(args, **kwargs):
    codec=args[args.index('-c:v')+1]
    if codec=='av1_qsv':
        raise subprocess.TimeoutExpired(args,12)
    assert 'size=2688x1512:rate=60000/1001' in ' '.join(args)
    return subprocess.CompletedProcess(args,1 if codec=='av1_nvenc' else 0)

with patch('backend.installed_encoders',return_value={'libx264','libsvtav1','av1_nvenc','av1_qsv','hevc_videotoolbox'}),patch('backend.subprocess.run',side_effect=fake_run):
    results=encoders(2688,1512,'60000/1001')
    assert [row['codec'] for row in results]==['libx264','libsvtav1','hevc_videotoolbox']
    assert [row['crf'] for row in results]==[True,True,False]
print('Absent, failing and timed-out encoders hidden')

from backend import encode
clip = dict(path="clip.mp4", offset=0, length=1, w=2688, h=1512, fps="60000/1001", audio=True)
def export_args(codec, extra=""):
    with patch("backend.trial_encoder", return_value=[]):
        return encode([clip], "test-unused.mp4", codec, "b:v", "20M", extra, 10)
for codec in ("av1_amf", "h264_amf", "hevc_amf"):
    cmd = export_args(codec)
    assert cmd[cmd.index("-pix_fmt")+1] == "nv12"
assert export_args("av1_amf", "-pix_fmt p010le").count("-pix_fmt") == 1
assert "-pix_fmt" not in export_args("libx264")
try:
    export_args("av1_amf", "-pix_fmt argb")
except ValueError:
    pass
else:
    raise AssertionError("ARGB accepted for AMF")
print("AMD YUV input format OK")

# The adapter providing AV1 can move when a display session disconnects.
def trial(args, **kwargs):
    device = args[args.index("-init_hw_device")+1]
    assert args[args.index("-pix_fmt")+1] == "nv12"
    return subprocess.CompletedProcess(args, int(device != working))

with patch("backend.sys.platform","win32"), patch("backend.subprocess.run",side_effect=trial):
    for working in ("d3d11va=road:0", "d3d11va=road:1"):
        cmd = encode([clip], "test-unused.mp4", "av1_amf", "b:v", "20M", "", 20)
        assert cmd[cmd.index("-init_hw_device")+1] == working
print("AMF reselects a working adapter on every segment")
