"""Package the committed project only. No dependencies beyond Python and local Git."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
from zipfile import ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
# Only the reviewed artwork and licensed web fonts are permitted as binary sources.
UI_ASSETS = {
    'web/src/app/enscape.png': '825a9655774df6185f32f05c284afa280d3e18aa31da14988adffa37938d5754',
    'web/src/fonts/PretendardVariable.woff2': '9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4',
    'web/src/fonts/inter/files/inter-latin-wght-normal.woff2': '7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90',
    'web/src/fonts/material/material-symbols-outlined.woff2': '87a0007e317cf4387eefaeacbeb355cf65ac6dcac256e343809ec3095ce8b150',
}
REQUIRED = set("""
web/src/fonts/LICENSE.txt web/src/fonts/inter/LICENSE web/src/fonts/material/LICENSE
README.md deploy/package-source.py docs/source-package.md deploy/runtime.ts deploy/check.ts
deploy/local.py integration/start.ts integration/app.ts integration/package.json
server/package.json server/src/app.ts web/index.html web/package.json web/pnpm-lock.yaml
web/tsconfig.json web/src/app/main.tsx web/src/app-cases.json vision/requirements.txt
vision/worker.py demo/generate.mjs demo/samples.py
""".split())
REQUIRED.update(UI_ASSETS)
FIXED = REQUIRED | set("""
web/e2e/stitch-local.mjs
.dockerignore Dockerfile deploy/package.json deploy/compose.yaml demo/README.md
docs/cross-session-qa.md docs/decisions.md docs/deployment.md docs/receipt-workflow.md
docs/rehearsal.md docs/session1-field-notices.md docs/session1-materials.md docs/field-standard.md
server/README.md server/openapi.yaml server/scripts/README.md server/docs/account-catalog.md
server/docs/cross-device-monthly.md vision/README.md web/README.md web/src/ui/demo.html web/src/app/original.css
""".split())
CODE = {
    'integration/': ('.ts',), 'server/src/': ('.ts',), 'server/scripts/': ('.ts',),
    'vision/': ('.py',), 'deploy/': ('.py', '.ts'), 'web/src/': ('.tsx', '.ts', '.css'),
    'server/test/': ('.ts',), 'test/': ('.test.mjs',),
    'web/e2e/': ('.mjs',), 'web/test/': ('.test.mjs',),
}
BLOCKED = re.compile(
    r'(?:^|[/._-])(?:node_modules|__pycache__|dist|build|cache|coverage|uploads?|captures?|screenshots?|'
    r'playwright-report|test-results|snapshots?|raw|originals?|private|env|secrets?|credentials?|passwords?|'
    r'backups?|dumps?|logs?|sqlite|db|data|local)(?:$|[/._-])', re.I)
PRIVATE = re.compile(
    r'-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|CERTIFICATE)-----|(?:github_pat_|gh[pousr]_|sk-)[\w-]{18,}|'
    r'\bAKIA[A-Z0-9]{16}\b|https?://[^\s/]+:[^\s/]+@|\bBearer\s+[A-Za-z0-9._-]{12,}|'
    r'(?<!\w)[a-z]:[\\/]+|/(?:users|home|volumes)/|file:[/]{2}|(?:OneDrive|AppData)[\\/]|'
    r'version https://git-lfs\.github\.com/spec/|[a-z0-9+/]{4096}', re.I)
NAME = r'(?<![\w-])(?!INVALID_)(?:[\w-]*[_-])?(?:api[_-]?key|secret|password|access[_-]?(?:code|token)|llm_base_url)'
# Quoted source literals and bare environment assignments. Type annotations and references are not values.
ASSIGNMENT = re.compile(NAME + r"""['"]?\s*[:=]\s*['"`]\s*(?!\$\{)([^\s,'"`}]+)""", re.I)
SETTING = re.compile(r'^[ \t]*(?:export\s+|\$env:)?' + NAME + r'\s*=\s*\S', re.M | re.I)
# Existing synthetic transport tests inject these harmless, explicitly scoped fixtures.
TEST_VALUES = {
    'test/admin-connections.test.mjs': {'https://onsite.invalid/v1'},
    'test/access.test.mjs': {'https://mock.invalid/v1'},
    'test/deployment.test.mjs': {'mock', 'https://mock.invalid'},
    'test/preview.test.mjs': {'do-not-pass', 'secret'},
}
# Exact synthetic literal and invalid URL fixtures. Edits must be reviewed again.
CATALOG_TEST_LINES = {
    '1014055039845e0c0b031064d32ef76f59caecc7853aee15bbfe5a3fc98eb972',
    'a54002c6d9d194dc172b2d20c51a2bb26eab0074dd35f62774cc55af9ccfe647',
}


class PackageError(Exception):
    pass


def selected(name):
    if name in FIXED:
        return True
    if not any(name.startswith(folder) and name.endswith(exts) for folder, exts in CODE.items()):
        return False
    if BLOCKED.search(name) or not re.fullmatch(r'[A-Za-z0-9._/-]+', name):
        return False
    return all(part and not part.startswith('.') and not part.endswith('.')
               and not re.fullmatch(r'(?i:aux|nul|con|prn|com\d|lpt\d)(?:\..*)?', part)
               for part in name.split('/'))


def git(*args, data=b''):
    env = {key: os.environ[key] for key in ('PATH', 'SystemRoot', 'WINDIR', 'SYSTEMDRIVE') if key in os.environ}
    env.update(GIT_ALLOW_PROTOCOL='', GIT_TERMINAL_PROMPT='0', GIT_NO_LAZY_FETCH='1',
               GIT_NO_REPLACE_OBJECTS='1', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
    result = subprocess.run(['git', '-C', str(ROOT), *args], input=data, capture_output=True, env=env,
                            timeout=30, check=False)
    if result.returncode:
        raise PackageError('로컬 Git 저장소와 커밋 원본을 확인하세요.')
    return result.stdout


def validate(name, contents):
    if name in UI_ASSETS:
        if sha256(contents).hexdigest() != UI_ASSETS[name]:
            raise PackageError('승인된 시작 이미지 또는 글꼴과 다릅니다. ' + name)
        return
    text = contents.decode('utf-8')
    if name == 'demo/samples.py':
        text = text.replace('"C:' + '/Windows"', '""')  # Static fallback for the system font directory.
    if name == 'server/test/catalog-transport.test.ts':
        text = '\n'.join(line for line in text.splitlines()
                         if sha256(line.strip().encode()).hexdigest() not in CATALOG_TEST_LINES)
    if ('\x00' in text or PRIVATE.search(text) or SETTING.search(text) or
            any(m[1] not in TEST_VALUES.get(name, ()) for m in ASSIGNMENT.finditer(text))):
        raise PackageError('개인 경로·인증정보 또는 원본 파일 가능성으로 중지했습니다. ' + name)
    if name == 'web/src/app-cases.json':
        cases = json.loads(text)
        if not isinstance(cases, dict) or cases.get('synthetic') is not True:
            raise PackageError('합성 예시 표시를 확인하세요.')


def committed_files():
    if not (ROOT / '.git').exists():
        raise PackageError('원래 Git 작업 폴더에서 실행하세요.')
    commit = git('rev-parse', '--verify', 'HEAD^{commit}').strip().decode('ascii')
    if not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}', commit):
        raise PackageError('커밋 번호를 확인하세요.')
    entries = {}
    total = 0
    for record in git('ls-tree', '-rlz', '--full-tree', commit).split(b'\0'):
        if not record:
            continue
        meta, raw = record.split(b'\t', 1)
        name = raw.decode('utf-8', errors='replace')
        if not selected(name):
            continue
        mode, kind, oid, size = meta.split()
        if mode not in (b'100644', b'100755') or kind != b'blob':
            raise PackageError('일반 파일만 보관할 수 있습니다.')
        total += int(size)
        limit = (4 if name in UI_ASSETS else 2) << 20
        if int(size) > limit or total > 16 << 20 or len(entries) >= 1000:
            raise PackageError('소스 크기 또는 개수 제한을 초과했습니다.')
        entries[name] = (oid, int(size))
    if not REQUIRED.issubset(entries) or len(set(n.lower() for n in entries)) != len(entries):
        raise PackageError('필수 파일 누락 또는 대소문자 중복을 확인하세요.')

    # Reading blobs by immutable object ID avoids worktree changes, smudge filters and archive attributes.
    stream = BytesIO(git('cat-file', '--batch', data=b''.join(oid + b'\n' for oid, _ in entries.values())))
    files = {}
    for name, (oid, size) in entries.items():
        header = stream.readline().split()
        content = stream.read(size)
        if header != [oid, b'blob', str(size).encode()] or len(content) != size or stream.read(1) != b'\n':
            raise PackageError('커밋 원본을 읽지 못했습니다.')
        validate(name, content)
        files[name] = content
    return commit, files

def package(commit, files):
    manifest = {'version': 1, 'commit': commit,
                'sha256': {name: sha256(body).hexdigest() for name, body in files.items()}}
    contents = {**files, 'SOURCE-MANIFEST.json': (json.dumps(manifest, sort_keys=True, indent=2) + '\n').encode()}
    result = BytesIO()
    with ZipFile(result, 'w', compression=ZIP_STORED) as archive:
        for name in sorted(contents):
            info = ZipInfo('khuddak/' + name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, contents[name])
    return result.getvalue()


def main():
    parser = argparse.ArgumentParser(description='현재 Git 커밋의 실행 소스와 안내서를 로컬 ZIP으로 보관합니다.')
    parser.add_argument('--directory', type=Path, default=Path(tempfile.gettempdir()),
                        help='저장소 밖의 기존 로컬 폴더. 기본값은 사용자 임시 폴더입니다.')
    parser.add_argument('--verify', action='store_true', help='현재 커밋으로 만든 ZIP을 다시 대조합니다.')
    args = parser.parse_args()
    if str(args.directory).startswith(('//', '\\\\')):
        raise PackageError('로컬 폴더를 사용하세요.')
    folder = args.directory.resolve(strict=True)
    if not folder.is_dir() or ROOT == folder or ROOT in folder.parents:
        raise PackageError('저장소 밖에 별도 로컬 폴더를 선택하세요.')
    commit, files = committed_files()
    output = package(commit, files)
    target = folder / ('khuddak-source-' + commit[:12] + '.zip')
    if not args.verify:
        try:
            fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_BINARY', 0), 0o600)
            with os.fdopen(fd, 'wb') as destination:
                destination.write(output)
        except FileExistsError:
            pass  # A previous run is acceptable only if the entire archive matches.
    try:
        info = target.lstat()
    except FileNotFoundError:
        raise PackageError('현재 커밋의 보관본을 찾지 못했습니다.') from None
    if not stat.S_ISREG(info.st_mode) or info.st_size != len(output) or target.read_bytes() != output:
        raise PackageError('기존 보관본과 일치하지 않습니다. 덮어쓰지 않았습니다.')
    print(f'{target.name}  {len(files)} files  {len(output)} bytes')
    print('SHA256 ' + sha256(output).hexdigest())


if __name__ == '__main__':
    try:
        main()
    except PackageError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)
    except (OSError, subprocess.SubprocessError, ValueError):
        print('로컬 Git, 파일 형식 및 보관 폴더를 확인하세요.', file=sys.stderr)
        raise SystemExit(1)
