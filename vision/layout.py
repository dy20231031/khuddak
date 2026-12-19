"""Split when both sides show transaction evidence, not just label/value columns."""
import re
from statistics import median
import numpy as np
from fields import business, compact, parse_date


def identity(words):
    text = ''.join(compact(w.text) for w in words)
    business_no = any(business(w.text) for w in words)
    date = any(parse_date(w.text) for w in words)
    approval = '승인번호' in text
    money = any(t in text for t in ('부가세', '공급가액', '합계', '결제금액', '승인금액', '과세', 'VAT'))
    sale = '영수증' in text or '매출전표' in text
    count = sum((business_no, date, approval, money, sale))
    return count >= 2 and (business_no or date or approval) and any(re.search(r'\d[,.\d]{2,}', w.text) for w in words)


def split(words, bounds, depth=0):
    if len(words) < 12 or depth >= 4:
        return [(words, bounds)]
    x0, y0, x1, y1 = bounds
    height = median(w.height for w in words)
    for horizontal in (False, True):
        start, end = (y0, y1) if horizontal else (x0, x1)
        length = end - start
        if length < height * 6:
            continue
        intervals = [(w.top, w.bottom) if horizontal else (w.left, w.right) for w in words]
        covered = np.zeros(length + 1, dtype=int)
        for lo, hi in intervals:
            covered[max(0, lo-start):min(length, hi-start)] += 1
        # Ignore touching borders and one noisy OCR box across a gutter.
        for tolerance in (0, 1):
            good = covered <= tolerance
            margin = round(length * .14)
            good[:margin] = good[-margin:] = False
            edges = np.flatnonzero(np.diff(np.r_[0, good, 0]))
            gaps = sorted(((hi-lo, (hi+lo)//2+start) for lo, hi in zip(edges[::2], edges[1::2])), reverse=True)
            for gap, cut in gaps[:10]:
                if gap < height * (1.5 if horizontal else .38):
                    break
                left, right = [], []
                for w in words:
                    (left if (w.y if horizontal else w.x) < cut else right).append(w)
                if min(len(left), len(right)) < 5 or not identity(left) or not identity(right):
                    continue
                if horizontal:
                    # Repeated card/payment blocks within one vertical receipt share an identity.
                    if not all(any(business(w.text) or '사업자' in compact(w.text) for w in side)
                               and any(parse_date(w.text) for w in side) for side in (left, right)):
                        continue
                    a, b = (x0, y0, x1, cut), (x0, cut, x1, y1)
                else:
                    a, b = (x0, y0, cut, y1), (cut, y0, x1, y1)
                return split(left, a, depth+1) + split(right, b, depth+1)
    return [(words, bounds)]


def prepare(image):
    # A small thermal receipt benefits from enlargement. A full PDF page needs a bounded size.
    w, h = image.size
    scale = min(2500 / max(w, h), max(1, min(2.5, 730 / min(w, h))))
    if abs(scale-1) > .04:
        image = image.resize((max(1, int(w*scale)), max(1, int(h*scale))))
    return image


def text_score(words):
    return sum(1 for w in words if w.score > .83 and re.search(r'[가-힣]{2,}|\d{3,}', w.text)) + 12*int(identity(words))


def regions(image, read, multi=True):
    im = prepare(image)
    words = read(im)
    if text_score(words) < 5 and np.std(np.asarray(im.convert('L').resize((130, 130)))) > 5:
        original = im
        for angle in (90, 270, 180):
            rotated = original.rotate(angle, expand=True)
            other = read(rotated)
            if text_score(other) > text_score(words):
                words, im = other, rotated
            if text_score(words) > 18:
                break
    boxes = (0, 0, im.width, im.height)
    groups = split(words, boxes) if multi else [(words, boxes)]
    for index, (items, rect) in enumerate(groups, 1):
        if len(groups) == 1:
            yield im, items, ''
        else:
            # Rerun at receipt resolution. This lets a small amount on a combined page be read.
            crop = prepare(im.crop(rect))
            suffix = f' · 영역 {index} ({rect[0]*100//im.width}%, {rect[1]*100//im.height}%)'
            yield crop, read(crop), suffix
