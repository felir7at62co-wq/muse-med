"""Reproducible source archives shared by the desktop BGM and PyAV recipes."""
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import tarfile


def sha256(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def copy_recipe(recipe, source):
    """Ship the helper alongside the standalone recipe for offline verification."""
    shutil.copytree(recipe, source / 'recipe', dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    shutil.copyfile(__file__, source / 'source_bundle.py')
    shutil.copyfile(recipe / 'SOURCE-NOTICES.txt', source / 'SOURCE-NOTICES.txt')


def package(output, archive_name):
    """Write a deterministic archive, inventory and checksums."""
    source = output / 'source'
    inventory = {p.relative_to(source).as_posix(): sha256(p) for p in sorted(source.rglob('*')) if p.is_file()}
    path = output / archive_name
    with path.open('wb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode='w') as archive:
            for name in inventory:
                info = archive.gettarinfo(source / name, arcname='source/' + name)
                info.mtime = info.uid = info.gid = 0
                info.uname = info.gname = ''
                info.mode = 0o644
                with (source / name).open('rb') as stream:
                    archive.addfile(info, stream)
    manifest = {'archive': archive_name, 'sha256': sha256(path), 'files': inventory}
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    (output / 'SHA256SUMS').write_text(f'{manifest["sha256"]}  {archive_name}\n{sha256(output / "manifest.json")}  manifest.json\n', encoding='utf-8')


def verify(output, archive_name):
    """Check the archive and any retained working files against their manifest."""
    manifest = json.loads((output / 'manifest.json').read_text())
    if manifest['archive'] != archive_name or sha256(output / archive_name) != manifest['sha256']:
        raise ValueError('Archive checksum mismatch')
    expected = f'{manifest["sha256"]}  {archive_name}\n{sha256(output / "manifest.json")}  manifest.json\n'
    if (output / 'SHA256SUMS').read_text() != expected:
        raise ValueError('Manifest checksum mismatch')
    with tarfile.open(output / archive_name) as archive:
        actual = {}
        for member in archive:
            name = member.name.removeprefix('source/')
            if not member.isfile() or name not in manifest['files'] or name in actual:
                raise ValueError('Unexpected source archive member')
            actual[name] = hashlib.file_digest(archive.extractfile(member), 'sha256').hexdigest()
        if actual != manifest['files']:
            raise ValueError('Source archive inventory mismatch')
    if (output / 'source').exists():
        actual = {p.relative_to(output / 'source').as_posix(): sha256(p) for p in (output / 'source').rglob('*') if p.is_file()}
        if actual != manifest['files']:
            raise ValueError('Working source inventory mismatch')
    print('Verified', len(manifest['files']), 'source files', flush=True)
