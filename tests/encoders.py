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
