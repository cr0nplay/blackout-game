from pathlib import Path
import zipfile
import json
root = Path(__file__).resolve().parent.parent
source = root / 'pixel-assets'
output = root / 'outputs'
output.mkdir(exist_ok=True)
target = output / 'grafik-blackout-pixel-assets.zip'
version = 2
while target.exists():
    target = output / f'grafik-blackout-pixel-assets-v{version}.zip'
    version += 1
files = []
for item in source.iterdir():
    if item.name in {'_source'}:
        continue
    if item.name == '_qa':
        files.extend(p for p in item.iterdir() if p.name in {'current-game.png','real-board.png','real-next.png','overview.png','validation.json','browser-validation.json','phaser-check.png','row-clear-demo.png'})
    elif item.is_dir():
        files.extend(p for p in item.rglob('*') if p.is_file())
    else:
        files.append(item)
with zipfile.ZipFile(target,'w',allowZip64=True) as archive:
    for file in sorted(files):
        archive.write(file, file.relative_to(source).as_posix(),compress_type=zipfile.ZIP_STORED if file.suffix=='.png' else zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(target) as archive:
    bad = archive.testzip()
    if bad:
        raise RuntimeError('ZIP checksum failed: '+bad)
    print(json.dumps({'path':str(target),'bytes':target.stat().st_size,'entries':len(archive.namelist()),'checksumTest':'passed'},ensure_ascii=False))
