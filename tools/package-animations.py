"""Package only the animation delivery, independently of the surrounding game."""
from pathlib import Path
import json
import zipfile

root = Path(__file__).resolve().parent.parent
output = root / 'outputs'
output.mkdir(exist_ok=True)
target = output / 'grafik-blackout-animations.zip'
version = 2
while target.exists():
    target = output / f'grafik-blackout-animations-v{version}.zip'
    version += 1
manifest = json.loads((root / 'animations/manifest.json').read_text(encoding='utf-8'))
files = [root / 'animations-preview.html', root / 'ANIMATIONS_README.md', root / 'animations/manifest.json']
for animation in manifest['animations']:
    files.extend(p for p in (root / 'animations' / animation['id']).rglob('*') if p.is_file())
files.extend(p for p in (root / 'assets').rglob('*') if p.is_file())
for name in ['runtime.cjs', 'prepare.cjs', 'render.cjs', 'encode.cjs', 'build-gallery.cjs', 'gallery.template.html', 'verify.cjs', 'contact.cjs', 'package-animations.py']:
    files.append(root / 'tools' / name)
files.append(root / 'qa/validation.json')
files.append(root / 'qa/gallery-validation.json')
with zipfile.ZipFile(target, 'w', allowZip64=True) as archive:
    for file in sorted(set(files)):
        compressed = file.suffix.lower() in {'.png', '.gif', '.mp4', '.webm', '.jpg', '.jpeg'}
        archive.write(file, file.relative_to(root).as_posix(), compress_type=zipfile.ZIP_STORED if compressed else zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(target) as archive:
    bad = archive.testzip()
    if bad:
        raise RuntimeError('ZIP checksum failed: ' + bad)
    print(json.dumps({'path':str(target), 'bytes':target.stat().st_size, 'entries':len(archive.namelist()), 'checksumTest':'passed'},ensure_ascii=False))
