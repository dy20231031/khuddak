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
    if count >= 2 and (business_no or date or approval):
        return any(re.search(r'\d[,.\d]{2,}', w.text) for w in words)
    # A faint scan can lose the date or part of the registration number.
    # Require an actual price as well as merchant and card transaction evidence.
    merchant = business_no or ('사업자' in text and money)
    price = any(re.search(r'(?<!\d)\d{1,3}[,.]\d{3}(?!\d)', w.text) for w in words)
    if merchant and '카드' in text and (money or '신용' in text) and price:
        return True
    # A sideways scan often loses registration labels. Keep distinct product
    # and payment blocks without interpreting a reference as a business ID.
    if '신용' not in text or '카드' not in text:
        return False
    references = {w.text.strip() for w in words if re.fullmatch(r'\d{7,12}', w.text.strip())}
    if len(references) < 2:
        return False
    products = '상품' in text or '품목' in text
    if not sideways(words):
        return bool(date and products and price and len(words) >= 18)
    return (date and products) or (price and len(words) >= 18)


def sideways(words):
    return sum(w.height > 1.2 * (w.right - w.left) for w in words) > len(words) / 2


def header_angle(words):
    if not sideways(words):
        return None
    header = [w.x for w in words if business(w.text) or '사업자' in compact(w.text)]
    if not header:
        header = [w.x for w in words if parse_date(w.text)]
    if not header:
        return None
    return 90 if median(header) >= median(w.x for w in words) else 270


def separate_transactions(left, right, horizontal, narrow):
    # Across columns and between differently rotated slips, identity on
    # both sides of a gap is sufficient. Along a slip a card footer often
    # repeats the date and amount, so require merchant evidence as well.
    if sideways(left) == horizontal or sideways(right) == horizontal:
        return True
    sides = (left, right)
    merchants = [{b for w in side if (b := business(w.text))} for side in sides]
    if all(len(numbers) >= 2 for numbers in merchants):
        return True
    if narrow and not all(merchants):
        return False
    dates = [{d for w in side if (d := parse_date(w.text))} for side in sides]
    if not all(dates) or not all(numbers or any('사업자' in compact(w.text) for w in side)
                                 for side, numbers in zip(sides, merchants)):
        return False
    if merchants[0] == merchants[1] and dates[0] == dates[1]:
        # The same store and day can be a second purchase, but a repeated
        # footer alone is insufficient to establish that.
        texts = [''.join(compact(w.text) for w in side) for side in sides]
        approvals = [set(re.findall(r'승인(?:번호|NO)(\d{6,10})(?!\d)', t)) for t in texts]
        return ((all(approvals) and approvals[0] != approvals[1])
                or all('영수증' in t or '매출전표' in t for t in texts))
    return True


def split(words, bounds, depth=0):
    if len(words) < 12 or depth >= 4:
        return [(words, bounds)]
    x0, y0, x1, y1 = bounds
    # On scanned sheets some receipts are turned sideways. A tall OCR box is
    # then a line of text, not the size of its font.
    height = median(min(w.height, max(1, w.right - w.left)) for w in words)
    projections = {}
    for horizontal in (False, True):
        start, end = (y0, y1) if horizontal else (x0, x1)
        length = end - start
        if length < height * 6:
            continue
        intervals = [(w.top, w.bottom) if horizontal else (w.left, w.right) for w in words]
        covered = np.zeros(length + 1, dtype=int)
        for lo, hi in intervals:
            covered[max(0, lo-start):min(length, hi-start)] += 1
        projections[horizontal] = start, length, covered
    # Prefer a clear gap on either axis to cutting through a noisy OCR box.
    for tolerance in (0, 1):
        for horizontal, (start, length, covered) in projections.items():
            good = covered <= tolerance
            margin = round(length * .14)
            good[:margin] = good[-margin:] = False
            edges = np.flatnonzero(np.diff(np.r_[0, good, 0]))
            gaps = []
            for lo, hi in zip(edges[::2], edges[1::2]):
                if hi - lo < height / 3:
                    continue
                # A blank strip bordered by dense blocks on both sides is
                # stronger than a similar gap next to an isolated annotation.
                band = round(height)
                support = min(covered[max(0, lo-band):lo].mean(), covered[hi:hi+band].mean())
                gaps.append((hi - lo + min(support, 5), hi - lo, (hi + lo)//2 + start))
            for _, gap, cut in sorted(gaps, reverse=True)[:10]:
                left, right = [], []
                for w in words:
                    (left if (w.y if horizontal else w.x) < cut else right).append(w)
                if min(len(left), len(right)) < 5 or not identity(left) or not identity(right):
                    continue
                if not separate_transactions(left, right, horizontal, gap < height * 1.5):
                    continue
                if horizontal:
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
    angles = [header_angle(items) for items, _ in groups]
    known = [a for a in angles if a]
    # Only borrow a rotation when at least two independently oriented slips agree.
    shared = known[0] if len(known) >= 2 and len(set(known)) == 1 else None
    for index, (items, rect) in enumerate(groups, 1):
        if len(groups) == 1:
            yield im, items, ''
        else:
            # Rerun at receipt resolution. This lets a small amount on a combined page be read.
            crop = prepare(im.crop(rect))
            # Keep label/value pairs on one line for extraction. The merchant
            # block usually heads the slip. Reorient before the existing OCR pass.
            if sideways(items):
                angle = angles[index - 1] or shared
                if angle:
                    crop = crop.rotate(angle, expand=True)
            suffix = f' · 영역 {index} ({rect[0]*100//im.width}%, {rect[1]*100//im.height}%)'
            yield crop, read(crop), suffix
