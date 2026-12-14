"""Build an x64 portable Windows folder and zip. Run with a build-host Python."""
import filecmp
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / 'src-tauri/target/portable-inputs'
OUT = ROOT / 'dist/Road HUD'

# Only the local PBF reader is used. PyOsmium's replication client is unused.
ARCHIVES = [
    ('https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip',
     '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'),
    ('https://files.pythonhosted.org/packages/4a/82/6c0f07dd340f851c98164ff0ec62f565f17fe7181218321ba71483fb0c2b/osmium-4.4.0-cp312-cp312-win_amd64.whl',
     '494628846816a10437fed0d70ed49fa9c627032394546ad89d0d35622d9148bd'),
]


def fetch():
    CACHE.mkdir(parents=True, exist_ok=True)
    for url, digest in ARCHIVES:
        path = CACHE / url.split('/')[-1]
        if not path.exists():
            data = urllib.request.urlopen(url, timeout=120).read()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f'Checksum mismatch: {url}')
            path.write_bytes(data)
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f'Checksum mismatch: {path}')
        yield path


def main():
    os.chdir(ROOT)
    archives = list(fetch())
    if '--fetch-only' in sys.argv:
        return
    if sys.platform != 'win32':
        sys.exit('Run on Windows x64 to build the application.')
    subprocess.run(['cargo', 'build', '--manifest-path', 'src-tauri/Cargo.toml',
                    '--locked', '--release', '--features', 'custom-protocol'], check=True)
    OUT.parent.mkdir(exist_ok=True)
    # Stage a clean tree so local maps and stale DLLs cannot enter the zip.
    with tempfile.TemporaryDirectory(dir=OUT.parent) as stage:
        folder = Path(stage) / OUT.name
        runtime = folder / 'runtime'
        for archive in archives:
            with zipfile.ZipFile(archive) as z:
                z.extractall(runtime)
        for tool in ('ffmpeg.exe', 'ffprobe.exe'):
            src = shutil.which(tool)
            if not src:
                sys.exit(f'Build host needs a static {tool} on PATH')
            shutil.copy2(src, runtime / tool)
        shutil.copy2('src-tauri/target/release/road-hud.exe', folder / 'Road HUD.exe')
        subprocess.run([sys.executable, 'tests/portable.py', folder], check=True)
        print(shutil.make_archive(str(OUT.parent / 'Road-HUD-Windows-x64'), 'zip',
                                  stage, folder.name))
        for src in folder.rglob('*'):
            if src.is_file():
                dst = OUT / src.relative_to(folder)
                dst.parent.mkdir(parents=True, exist_ok=True)
                if not dst.exists() or not filecmp.cmp(src, dst, shallow=False):
                    shutil.copy2(src, dst)


if __name__ == '__main__':
    main()
