"""Local receipt recognition. stdout contains only structured NDJSON events."""
import base64
import hashlib
import json
import os
import sys
from contextlib import redirect_stdout
from io import BytesIO
from pathlib import Path

OUT = sys.stdout


def emit(kind, **kwargs):
    print(json.dumps(dict(type=kind, **kwargs), ensure_ascii=False, allow_nan=False), file=OUT, flush=True)


def inference_threads():
    # Leave room for the web server and the rest of the evaluation laptop.
    available = getattr(os, 'process_cpu_count', os.cpu_count)() or 1
    if available < 4:
        return max(1, available - 1)
    return min(6, max(3, available // 3))


def cpu_sessions(ocr, settings):
    """Pass local sessions to RapidOCR so idle stages do not spin on the CPU."""
    import onnxruntime as ort
    from omegaconf import flag_override

    threads = inference_threads()
    for task in ('Det', 'Cls', 'Rec'):
        options = ort.SessionOptions()
        options.log_severity_level = 4
        options.enable_cpu_mem_arena = False
        options.intra_op_num_threads = 1 if task == 'Cls' else threads
        options.inter_op_num_threads = 1
        options.add_session_config_entry('session.intra_op.allow_spinning', '0')
        # Split long operations into shrinking chunks on heterogeneous cores.
        options.add_session_config_entry('session.dynamic_block_base', '4')
        cfg = ocr.cfg[task]
        with flag_override(cfg, 'allow_objects', True):
            cfg.session = ort.InferenceSession(settings[f'{task}.model_path'], sess_options=options,
                                               providers=['CPUExecutionProvider'])


def engine(warmup=False):
    import rapidocr
    from rapidocr import RapidOCR, LangRec, OCRVersion, ModelType
    import cv2
    import numpy as np
    from fields import Word
    settings = {'Rec.lang_type': LangRec.KOREAN, 'Rec.model_type': ModelType.MOBILE,
                'Rec.ocr_version': OCRVersion.PPOCRV5, 'Global.log_level': 'error',
                'EngineConfig.onnxruntime.intra_op_num_threads': 3,
                'EngineConfig.onnxruntime.inter_op_num_threads': 1}
    if not warmup:
        folder = Path(rapidocr.__file__).parent / 'models'
        for task, name in [('Det', 'PP-OCRv6_det_small.onnx'), ('Cls', 'ch_ppocr_mobile_v2.0_cls_mobile.onnx'),
                           ('Rec', 'korean_PP-OCRv5_rec_mobile.onnx')]:
            model = folder / name
            if not model.is_file():
                raise FileNotFoundError('OCR model')
            settings[f'{task}.model_path'] = str(model)
    cv2.setNumThreads(1)
    ocr = RapidOCR(params=settings)
    if not warmup:
        cpu_sessions(ocr, settings)

    def recognize(image):
        result = ocr(cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR),
                     use_det=True, use_cls=True, use_rec=True)
        if not result.txts:
            return []
        words = []
        for txt, confidence, box in zip(result.txts, result.scores, result.boxes):
            xs, ys = box[:, 0], box[:, 1]
            if not txt.strip() or len(txt) > 200:
                continue
            words.append(Word(txt, float(confidence), int(xs.min()), int(ys.min()),
                              int(xs.max()), int(ys.max())))
        return words

    def text_line(image):
        result = ocr(cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR),
                     use_det=False, use_cls=False, use_rec=True)
        if not result.txts:
            return '', 0.0
        return result.txts[0], float(result.scores[0])

    recognize.line = text_line
    return recognize


def crops(image, evidence):
    # Only allowlisted amount labels and digits leave the worker.
    result = {}
    for field, word in evidence.items():
        if word.right <= word.left or word.bottom <= word.top:
            continue
        fragment = image.crop((word.left, word.top, word.right, word.bottom)).convert('L')
        fragment.thumbnail((360, 100))
        buf = BytesIO()
        fragment.save(buf, format='PNG')
        result[field] = 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()
    return result


def analyze(content, fmt, read):
    from documents import pictures, DocumentError, MAX_ITEMS
    from fields import extract, recover_labels
    from layout import regions
    count = 0
    for position, pic in enumerate(pictures(content, fmt), 1):
        emit('progress', location=pic.location, count=count)
        for image, words, suffix in regions(pic.image, read, pic.multi):
            if count >= MAX_ITEMS:
                raise DocumentError('영수증이 180건을 넘습니다. 원본을 나누어 실행해 주세요.')
            values, evidence = extract(recover_labels(image, words, getattr(read, 'line', None)))
            digest = hashlib.sha256(image.tobytes())
            values.update(location=pic.location + suffix, position=position, fingerprint=digest.hexdigest(),
                          snippets=crops(image, evidence), source='로컬 OCR')
            count += 1
            yield values
    emit('done', count=count)


def run():
    try:
        from documents import MAX_BYTES, DocumentError
        fmt = sys.argv[1] if len(sys.argv) == 2 else ''
        if fmt == '--prepare':
            from PIL import Image, ImageDraw
            read = engine(warmup=True)
            image = Image.new('RGB', (520, 180), 'white')
            ImageDraw.Draw(image).text((20, 55), 'TOTAL 16,000', fill='black', font_size=48)
            if not read(image):
                raise RuntimeError('warmup')
            emit('ready')
            return 0
        read = engine()
    except Exception:
        emit('error', message='로컬 인식 환경을 사용할 수 없습니다. 서버에서 vision/worker.py --prepare를 실행하세요.')
        return 1
    try:
        content = sys.stdin.buffer.read(MAX_BYTES + 1)
        for receipt in analyze(content, fmt, read):
            emit('receipt', receipt=receipt)
        return 0
    except DocumentError as e:
        emit('error', message=str(e))
    except BrokenPipeError:
        return 1
    except Exception:
        emit('error', message='원본을 열 수 없습니다. 손상되거나 암호가 설정된 파일인지 확인하세요.')
    return 1


if __name__ == '__main__':
    os.environ.setdefault('OMP_NUM_THREADS', '2')
    with redirect_stdout(sys.stderr):
        raise SystemExit(run())
