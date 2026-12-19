"""Return just the selected page or embedded picture as JPEG on stdout."""
from contextlib import closing, redirect_stdout
from io import BytesIO
import sys

from PIL import Image
from documents import DocumentError, MAX_BYTES, MAX_ITEMS, pictures


def preview(content, fmt, position):
    if fmt not in ('pdf', 'pptx', 'xlsx'):
        raise DocumentError('문서 형식을 확인하세요.')
    if type(position) is not int or not 1 <= position <= (100 if fmt == 'pdf' else MAX_ITEMS):
        raise DocumentError('원본 위치를 확인하세요.')

    # Count pictures before recognition splits a page into multiple transactions.
    with closing(pictures(content, fmt)) as frames:
        for number, frame in enumerate(frames, 1):
            with frame.image as source:
                if number != position:
                    continue
                source.thumbnail((2200, 2200), Image.Resampling.LANCZOS)
                # Copy only oriented pixels, never the source EXIF, comments or profile.
                with Image.new('RGB', source.size) as clean, BytesIO() as output:
                    clean.paste(source)
                    clean.save(output, format='JPEG', quality=90)
                    return output.getvalue()
    raise DocumentError('선택한 원본이 없습니다.')


def run():
    try:
        with redirect_stdout(sys.stderr):
            data = preview(sys.stdin.buffer.read(MAX_BYTES + 1), sys.argv[1], int(sys.argv[2]))
    except (ImportError, MemoryError):
        return 3
    except Exception:
        # Parser exceptions may include private document values or file paths.
        return 2
    sys.stdout.buffer.write(data)
    return 0


if __name__ == '__main__':
    raise SystemExit(run())
