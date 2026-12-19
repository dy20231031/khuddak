"""Run a local-only rehearsal, optionally loading just the account catalogue into memory."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import unicodedata
import zipfile


ROOT = Path(__file__).resolve().parents[1]
LIMIT = 40 * 1024 * 1024


def account_input(path):
    if path.suffix.lower() == '.xlsx' and 0 < path.stat().st_size <= LIMIT:
        return path.read_bytes()
    if path.suffix.lower() == '.zip':
        with zipfile.ZipFile(path, metadata_encoding='utf-8') as archive:
            def is_ledger(info):
                name = unicodedata.normalize('NFC', info.filename)
                return (not name.startswith('__') and '전표' in Path(name).name and
                        name.lower().endswith('.xlsx') and not Path(name).name.startswith('~$'))
            matches = [info for info in archive.infolist() if is_ledger(info)]
            if len(matches) == 1 and 0 < matches[0].file_size <= LIMIT:
                return archive.read(matches[0])
    raise ValueError('계정표를 확인하세요. 단일 전표 엑셀 또는 해당 엑셀이 하나인 ZIP을 사용하세요.')


def main():
    parser = argparse.ArgumentParser(description='후딱 로컬 시연 전용. 외부 바인딩과 사내 LLM을 끕니다.')
    parser.add_argument('--catalog', type=Path, help='로컬 계정표가 있는 전표 XLSX 또는 ZIP')
    parser.add_argument('--port', default=8787, type=int)
    parser.add_argument('--node', default='node')
    parser.add_argument('--enswer', action='store_true', help='기존 DB를 사용하는 규칙 기반 엔서 켜기')
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('포트를 확인하세요.')
    try:
        data = account_input(args.catalog) if args.catalog else None
    except (OSError, ValueError, zipfile.BadZipFile, RuntimeError):
        parser.error('계정표를 열지 못했습니다. 40MB 이하 전표 XLSX 한 개를 지정하세요.')
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('KHUDDAK_')}
    env.update(KHUDDAK_PROFILE='local', KHUDDAK_BIND='127.0.0.1', KHUDDAK_PORT=str(args.port))
    if args.enswer:
        env['KHUDDAK_ENSWER'] = '1'
    for key in ['KHUDDAK_OCR_LIB', 'KHUDDAK_PYTHON']:
        if os.environ.get(key):
            env[key] = os.environ[key]
    if data:
        env['KHUDDAK_ACCOUNTS_XLSX'] = '-'
    command = [args.node, '--disable-warning=ExperimentalWarning', 'integration/start.ts']
    process = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.PIPE)
    try:
        if data:
            process.stdin.write(data)
        process.stdin.close()
        del data
        return process.wait()
    except KeyboardInterrupt:
        try:
            return process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.terminate()
            return process.wait()


if __name__ == '__main__':
    sys.exit(main())
