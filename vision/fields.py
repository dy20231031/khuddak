"""Field extraction independent of the ERP ledger. No card or full OCR output."""
import re
from dataclasses import dataclass
from datetime import date
from statistics import median
from unicodedata import normalize


@dataclass(frozen=True)
class Word:
    text: str
    score: float
    left: int
    top: int
    right: int
    bottom: int
    reread: str | None = None

    @property
    def y(self):
        return (self.top + self.bottom) / 2

    @property
    def x(self):
        return (self.left + self.right) / 2

    @property
    def height(self):
        return max(1, self.bottom - self.top)


def lines(words):
    if not words:
        return []
    groups = []
    typical = median(w.height for w in words)
    for word in sorted(words, key=lambda w: w.y):
        options = [(abs(median(w.y for w in row) - word.y), row) for row in groups[-3:]]
        distance, row = min(options, key=lambda e: e[0], default=(99999, []))
        if row and distance < max(4, min(typical * .5, .48 * max(word.height, median(w.height for w in row)))):
            row.append(word)
        else:
            groups.append([word])
    return [sorted(row, key=lambda w: w.left) for row in groups]


def compact(text):
    return re.sub(r"[^가-힣A-Za-z0-9]", "", normalize("NFKC", text)).upper()


def row_text(row):
    return ' '.join(w.text.strip() for w in row)


BIZ = re.compile(r'(?<!\d)(\d{3})(?:\s*[-‐]\s*|\s+)(\d{2})(?:\s*[-‐]\s*|\s+)(\d{5})(?!\d)')
BIZ_OR_DIGITS = re.compile(r'(?<!\d)\d{10}(?!\d)|' + BIZ.pattern)
BIZ_LABEL = re.compile(r'(?:사업자(?:등록)?(?:번호|NO)?|사업번호)$')
OTHER_NUMBER = re.compile(
    r'승인|가맹점(?:번호|NO)|전화|연락처|휴대폰|핸드폰|팩스|TEL|PHONE|FAX|'
    r'카드|회원|주문|단말기|단말번호|거래번호|전표번호|영수증번호|고객번호|매장번호|'
    r'계좌|일련번호|접수번호|고유번호|예약번호|인증번호')
DATE = re.compile(r'(?<!\d)(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})')
CARD = re.compile(r'(카드번호|회원번호|소유자|카드소지|소지자|가맹점번호|카드사용자|카드사명|카드주|카드명|고객명|주문번호|카드명의|대표자|단말기번호|CREDITCARDNO|CARDNO)')
KEYS = ('total', 'taxableSupply', 'exempt', 'vat')
AMOUNT = re.compile(r'(?<![\d.,\-])(?:\d{1,3}(?:[,.\s]\d{3}){1,3}|\d{1,9})(?![\d.,\-])')
LABELS = [
    ('exempt', r'(?:비과세|면세|불과세)(?:품목|상품|물품|대상|품|공급|매출)?(?:금액|가액|합계|액|가)?$'),
    ('taxableSupply', r'(?:과세(?:대상|상품|물품|물건|매출)?(?:공급가액|공급금액|금액|가액|합계|상품가|액|매출|물품가)|공급가액|공급금액|과표금액|과세표준|세전금액|과세가|공급가|과세|부가세제외금액)$'),
    ('vat', r'(?:부가가치세|부가세액|부가세|부가가치세액|부과세|세액|VAT|TAX)(?:합계|금액|AMOUNT)?$'),
    ('total', r'(?:총결제금액|승인금액|결제금액|지불금액|결제합계|결제액|청구금액|판매금액|합계금액|총금액|총액|받을금액|총합계|최종금액|총지불액|합계|카드결제|GRANDTOTAL|TOTAL|승인액|결제대금)$'),
]


def money(text):
    raw = normalize("NFKC", text).strip()
    if re.search(r'\d\s*[-/]\s*\d|[*×]\d{3,}|[−-]\s*\d|\d\s*원?\s*[−-]$', raw):
        return None
    matches = list(AMOUNT.finditer(raw))
    if not matches:
        return None
    value = re.sub(r'\D', '', matches[-1][0])
    if len(value) > 9 or (len(value) > 1 and value[0] == '0'):
        return None
    return int(value)


def parse_date(text):
    match = DATE.search(text)
    if not match:
        match = re.search(r'(?:일시|승인일|결제일|거래일|일자)\s*[:：]?\s*(20\d{2})(\d\d)(\d\d)', text)
    if not match:
        return None
    try:
        return date(*map(int, match.groups())).isoformat()
    except ValueError:
        return None


def registration_candidates(text, *, allow_format=True):
    """Only the label immediately preceding a number can qualify plain digits."""
    clean = normalize('NFKC', text)
    candidates = set()
    for match in BIZ_OR_DIGITS.finditer(clean):
        prefix = compact(clean[:match.start()])
        formatted = (allow_format and BIZ.fullmatch(match[0])
                     and not CARD.search(prefix) and not OTHER_NUMBER.search(prefix))
        if not BIZ_LABEL.search(prefix) and not formatted:
            continue
        digits = re.sub(r'\D', '', match[0])
        candidates.add(f'{digits[:3]}-{digits[3:5]}-{digits[5:]}')
    return candidates


def business(text):
    candidates = registration_candidates(text)
    return next(iter(candidates)) if len(candidates) == 1 else None


def row_registrations(row, previous=()):
    # Retain the row label when OCR returns separate label and number boxes.
    # A distant column, or a label above a formatted number, must not turn
    # an approval, phone or terminal ID into a merchant registration number.
    allow_format = True
    if previous and row[0].top - previous[-1].bottom < 1.5 * row[0].height:
        prior = compact(row_text(previous))
        if (CARD.search(prior) or OTHER_NUMBER.search(prior)) and not re.search(r'\d', prior):
            allow_format = False
    values = set()
    start = 0
    for i in range(1, len(row) + 1):
        if i < len(row) and row[i].left - row[i-1].right <= 12 * max(row[i-1].height, row[i].height):
            continue
        text = row_text(row[start:i])
        values.update(registration_candidates(text, allow_format=allow_format))
        if CARD.search(compact(text)) or OTHER_NUMBER.search(compact(text)):
            allow_format = False
        start = i
    return values


# Only take text after a merchant label or a distinctive business heading.
# A neighboring name on a cardholder/representative row is never a fallback.
MERCHANT = re.compile(
    r'^[\[(【]?\s*(?:(?:(?:판매자|판매처|공급자|가맹점|매출처)\s*)?상\s*호(?:\s*명)?|'
    r'(?:주문|구매|결제|이용|방문|사용)\s*매장(?:명)?(?=\s*[:：])|'
    r'가\s*맹\s*점(?:\s*명)?|매장(?=\s*[:：])|매\s*장\s*명|지?\s*점\s*명|거래처(?:명)?|판매점(?:명)?|'
    r'업체명|점포명|상점명|사업장명|사업자명|법인명)'
    r'\s*[\])】]?\s*[:：]?\s*')
CONTACT = re.compile(
    r'대표(?:자)?|사업자(?:등록)?(?:번호)?|소재지|주소|연락처|(?:전화|휴대폰)(?:번호)?|'
    r'(?<![A-Z])(?:TEL|FAX)\.?\s*[:(0-9 ]|(?<!\d)\d{2,4}[\s)-]\d{3,4}[- ]\d{4}(?!\d)', re.I)
HEADING = re.compile(
    r'(?:점|마트|주유소|식당|상사|문구|카페|커피|상점|호텔|편의점|약국|스토어|베이커리|'
    r'음식점|세탁소|서비스|주식회사)$|^(?:주식회사|유한회사|\(주\)|\(유\))\s*.{2,}')
NOT_MERCHANT = re.compile(
    r'주소|소재지|대표|사업자|영수증|전화|연락처|고객|명의|매출표|전표|메모|안내|휴대폰|'
    r'(?:^|[^A-Z])(?:TEL|FAX)(?:[^A-Z]|$)|RECEIPT|CUSTOMER|CREDIT|CARD|ORDER|PAYMENT|'
    r'번호|카드|금액|결제|개인|담당자|주문자|직원명|사원명|서명|회원|성명|소지자|판매원|승인|'
    r'특별시|광역시|[가-힣]+(?:시|도)[가-힣]{1,6}(?:시|구|군)[가-힣]{1,8}(?:동|읍|면|로|길)|'
    r'[가-힣]+(?:로|길|번지|대로|동|읍|면)\d|\d+(?:층|호|번지)|\d{4}')


def store_name(text, near_top):
    normalized = normalize("NFKC", text).strip(" :-*")
    label = MERCHANT.match(normalized)
    body = normalized[label.end():] if label else normalized
    value = CONTACT.split(body, 1)[0].strip(" :-|/[]")
    # A terminal outlet code can follow a branch heading. Never strip an
    # arbitrary ID from a name or interpret a code as the name itself.
    if near_top and not label and re.fullmatch(r'[가-힣A-Za-z() ]{3,32}점\s*\d{4,6}', value):
        value = re.sub(r'\s*\d+$', '', value)
    if not label and (not near_top or not HEADING.search(value)):
        return None
    key = compact(value)
    if not (2 <= len(key) <= 40) or len(value) > 40 or not re.search('[가-힣a-zA-Z]', value):
        return None
    if (CARD.search(key) or NOT_MERCHANT.search(key) or re.search(r'[*@#]|https?://', value, re.I)
            or key in ('가맹점', '판매점', '지점', '본점', '상호', '상호명', '매장명', '점명', '업체명', '주식회사')):
        return None
    return value


def merchant_name(rows):
    anchors = [i for i, row in enumerate(rows[:9])
               if row_registrations(row, rows[i-1] if i else ())]
    headings = []
    typical = median(word.height for row in rows for word in row) if rows else 0
    for i, row in enumerate(rows):
        text = row_text(row)
        if MERCHANT.match(normalize("NFKC", text)):
            # Receipt numbers are often printed in a separate column on this line.
            value = store_name(row[0].text, False)
            if value and row[0].score >= .8:
                return value
            if len(row) > 1 and min(w.score for w in row[:2]) >= .8:
                value = store_name(text, False)
                if value:
                    return value
            continue
        if i >= min(9, len(rows) // 2 + 1):
            continue
        key = compact(text)
        if CARD.search(key) or re.search('대표|소재지|주소|담당자|회원|고객|소지자|카드|판매원', key):
            continue
        distance = min((abs(a-i) for a in anchors), default=99)
        value = store_name(row[0].text, True) or store_name(text, True)
        if value and row[0].score >= .8:
            headings.append((0 if distance <= 3 else 1, i, value))
        # A large, isolated wordmark is weaker evidence than a shop label or legal name.
        if i < 2 and any(0 < a-i <= 4 for a in anchors):
            title = [w for w in row if w.height >= typical * 1.35 and w.score >= .9]
            if not title or max(w.height for w in title) < typical * 1.8:
                continue
            value = row_text(title)
            if (re.fullmatch(r'[A-Za-z][A-Za-z -]{3,23}', value)
                    and not NOT_MERCHANT.search(compact(value))
                    and not re.search(r'COPY|SALES|SHOP|INVOICE|WELCOME|THANK|TAX|VISA|MASTER|STORE|STAFF|HOLDER', value, re.I)):
                headings.append((2, i, value))
    return min(headings)[2] if headings else None


# A suffix alone is not address evidence ("반드시", "제시", "방문시").
MUNICIPAL_CITIES = frozenset("""
수원시 성남시 의정부시 안양시 부천시 광명시 평택시 동두천시 안산시 고양시 과천시 구리시 남양주시
오산시 시흥시 군포시 의왕시 하남시 용인시 파주시 이천시 안성시 김포시 화성시 광주시 양주시 포천시 여주시
춘천시 원주시 강릉시 동해시 태백시 속초시 삼척시 청주시 충주시 제천시 천안시 공주시 보령시 아산시
서산시 논산시 계룡시 당진시 전주시 군산시 익산시 정읍시 남원시 김제시 목포시 여수시 순천시 나주시
광양시 포항시 경주시 김천시 안동시 구미시 영주시 영천시 상주시 문경시 경산시 창원시 진주시 통영시
사천시 김해시 밀양시 거제시 양산시 제주시 서귀포시
""".split())


def locate_city(text):
    # OCR often joins the province and city. Do not treat "결제일시" or a shop name as a city.
    line = normalize("NFKC", text).strip()
    line = re.sub(r'^(?:(?:사업장|가맹점|매장)?주소|소재지)\s*:?\s*', '', line)
    line = re.sub(r'^(?:경기도|강원(?:특별자치)?도|충청[남북]도|경상[남북]도|전라[남북]도|전북특별자치도|제주특별자치도)\s*', '', line)
    m = re.search(r'(?:^|\s)(서울|부산|인천|대구|광주|대전|울산|세종)(?:특별자치시|특별시|광역시|시(?=\s|[가-힣]+구|$)|\s+(?=[가-힣]+[구군]))', line)
    if m:
        return m[1] + '시'
    for m in re.finditer(r'(?:^|\s)([가-힣]{2,4}?시)(?=\s|[가-힣]{1,5}구|$)', line):
        if m[1] in MUNICIPAL_CITIES:
            return m[1]
    return None


def valid_registration_digits(value):
    """Check the printed check digit; never repair or complete the number."""
    if not re.fullmatch(r'[1-9][0-9]{9}', value) or len(set(value)) == 1:
        return False
    weights = (1, 3, 7, 1, 3, 7, 1, 3, 5, 1)
    total = sum(int(n) * w for n, w in zip(value, weights)) + int(value[8]) * 5 // 10
    return total % 10 == 0


def header_registration(rows, approval):
    """A bare number needs a distinct seller/address block in the upper right."""
    if len(rows) < 6:
        return None
    candidates = [(i, w) for i, row in enumerate(rows[:8]) for w in row
                  if re.fullmatch(r'\d{10}', w.text.strip())]
    if len(candidates) != 1:
        return None
    index, word = candidates[0]
    digits = word.text.strip()
    if (not index or word.score < .97 or approval == digits or not valid_registration_digits(digits)):
        return None
    words = [w for row in rows for w in row]
    left, right = min(w.left for w in words), max(w.right for w in words)
    top, bottom = min(w.top for w in words), max(w.bottom for w in words)
    if word.x < (left + right) / 2 or word.y > top + .27 * (bottom - top):
        return None
    prior = [row_text(r) for r in rows[max(0, index - 3):index]]
    context = compact(' '.join([*prior, row_text(rows[index])]))
    if CARD.search(context) or OTHER_NUMBER.search(context) or re.search('번호|결제|거래일|적립|회원|주문', context):
        return None
    if not any(MERCHANT.match(t) or re.search(
            r'\(주\)|㈜|주식회사|유한회사|(?:마트|지점|편의점|식당|주유소|약국)$|[가-힣][가-힣A-Za-z ]{2,20}점(?:\s|\d|$)', t)
            for t in prior):
        return None
    for following in rows[index+1:index+3]:
        address = row_text(following)
        if not re.search(r'[가-힣]{1,8}(?:시|구|군|동|읍|면|대로|로|길)(?=[\s\d])', address):
            continue
        if OTHER_NUMBER.search(compact(address)) or parse_date(address):
            continue
        # A city and district may appear on a separate line above a street
        # number. A generic phrase ending in '시' is not a postal address.
        district = re.search(r'[가-힣]{1,6}(?:시|도|군|구|읍|면|동)\s*[가-힣]{1,7}(?:시|군|구|읍|면|동|대로|로|길)', address)
        if not (re.search(r'\d', address) or district or locate_city(address)):
            continue
        return f'{digits[:3]}-{digits[3:5]}-{digits[5:]}'
    return None


def recover_merchant(image, rows, read_line):
    """Read a missing left column only above a printed business registration."""
    for i in range(1, min(8, len(rows))):
        right = rows[i-1][0]
        if right.left < image.width * .52 or right.height < 8:
            continue
        if not row_registrations(rows[i], rows[i-1]):
            continue
        if merchant_name(rows):
            break
        pad = int(right.height * .12)
        y0, y1 = max(0, right.top - pad), min(image.height, right.bottom + pad)
        previous = None
        for fraction in (.41, .48):
            x1 = int(image.width * fraction)
            text, score = read_line(image.crop((0, y0, x1, y1)))
            text = normalize('NFKC', text).strip()
            label = MERCHANT.match(text)
            name = store_name(text, False)
            if (score < .90 or not label or not name
                    or compact(text[label.end():]) != compact(name)):
                return None
            if previous is not None and previous != name:
                return None
            previous = name
        return Word(text, score, 0, right.top, x1, right.bottom, reread='merchantName')
    return None


def reread_tax_amount(image, row, read_line):
    """Compare the numeric box with the entire printed row before accepting a reread."""
    if len(row) not in (2, 3):
        return None
    amount = row[-1]
    labels = row[:-1]
    label = compact(labels[0].text) if len(labels) == 1 else overlapping_label(labels)
    field = amount_label(label or '')
    if (field not in ('taxableSupply', 'vat') or max(w.score for w in labels) < .95
            or not any(re.fullmatch(pattern, label) for _, pattern in LABELS)
            or max(w.right for w in labels) >= amount.left):
        return None
    left = max(0, min(w.left for w in labels))
    top, bottom = max(0, min(w.top for w in row)), min(image.height, max(w.bottom for w in row))
    right = min(image.width, amount.right)
    if bottom <= top or not left < amount.left < right:
        return None
    # The two crops retain the printed digit sequence. No arithmetic reconstruction.
    price = r'[₩W]?([1-9][0-9]{0,2}(?:,[0-9]{3}){1,2}|[1-9][0-9]{0,8}|0)원?'
    digits, score = read_line(image.crop((amount.left, top, right, bottom)))
    parsed = re.fullmatch(price, normalize('NFKC', digits).strip())
    if not parsed or score < .95:
        return None
    line, confidence = read_line(image.crop((left, top, right, bottom)))
    combined = re.fullmatch(r'([가-힣A-Za-z]+)[:：]?' + price, re.sub(r'\s+', '', normalize('NFKC', line)))
    if (not combined or confidence < .95 or compact(combined[1]) != label
            or combined[2].replace(',', '') != parsed[1].replace(',', '')):
        return None
    return Word(parsed[1], min(score, confidence), amount.left, top, right, bottom, reread=field)


def aligned_vat_label(image, words, read_line):
    """Read a broken VAT label in the column of a clear tax-base label."""
    current, evidence = extract(words)
    supply = evidence.get('taxableSupply')
    if current['vat'] is not None or not supply or current['total'] is None:
        return None
    rows = lines(words)
    index = next(i for i, row in enumerate(rows) if supply in row)
    if len(rows[index]) != 2 or rows[index][-1] != supply:
        return None
    anchor = rows[index][0]
    if (min(anchor.score, supply.score) < .85 or anchor.right - anchor.left < supply.height * 1.3
            or anchor.right >= supply.left or amount_label(compact(anchor.text)) != 'taxableSupply'):
        return None
    # Require a single printed price in the immediately adjacent band. Never
    # calculate VAT, infer it from the row order or reuse another field's price.
    nearby = [row for row in rows[index+1:index+3]
              if .45 < (row[-1].y - supply.y) / supply.height < 1.2
              and abs(row[-1].right - supply.right) <= 1.8 * supply.height]
    if len(nearby) != 1:
        return None
    row = nearby[0]
    price = row[-1]
    left_text = compact(row_text(row[:-1]))
    if (price in evidence.values() or price.score < .93 or price.height < 12
            or not re.fullmatch(r'[₩￦\d\s.,]+원?', price.text) or money(price.text) is None
            or CARD.search(left_text) or re.search(r'\d|할인|적립|취소|번호|잔액|포인트|거스름|면세|합계', left_text)
            or amount_label(left_text) or any(amount_label(compact(w.text)) for w in row[:-1])):
        return None
    # A reread is optional. Accept only when the independently printed
    # components balance; do not fill an absent exemption with a numeric zero.
    printed = current['taxableSupply'] + money(price.text)
    if current['exempt'] is not None:
        printed += current['exempt']
    if printed != current['total']:
        return None
    # The label and the price can sit at different heights on a skewed photo.
    # Project the measured row offset, then compare differently padded crops.
    center = price.y + anchor.y - supply.y
    reads = []
    for scale, margin in ((.76, .08), (.72, 0), (.95, .07)):
        pad = margin * supply.height
        left = max(0, round(anchor.left - pad))
        right = min(price.left - 3, round(anchor.right + pad))
        top = max(0, round(center - price.height * scale / 2))
        bottom = min(image.height, round(center + price.height * scale / 2))
        if right <= left or bottom <= top:
            return None
        label, score = read_line(image.crop((left, top, right, bottom)))
        label = compact(label)
        if score < .85:
            continue
        if re.fullmatch(r'부가(?:가치)?세(?:액)?|VAT', label):
            reads.append((label, score))
        elif amount_label(label) or re.search('할인|면세|적립|포인트|취소', label):
            return None
    if (len(reads) < 2 or len({label for label, _ in reads}) != 1
            or max(score for _, score in reads) < .92):
        return None
    # Preserve the original digit box for the reviewer, as in recover_labels.
    tag = Word(reads[0][0], min(score for _, score in reads),
               price.left-3, price.top, price.left-1, price.bottom, reread='vat')
    updated, proof = extract([*words, tag])
    if proof.get('vat') != price or any(updated[k] != current[k] for k in current if k not in ('warning', 'vat')):
        return None
    return tag


def recover_labels(image, words, read_line):
    """Read the printed label next to a detached price without guessing a missing amount."""
    if not read_line or not words:
        return words
    rows = lines(words)
    labels = []
    for row in rows:
        word = row[-1]
        if word.left < .47 * image.width or word.y < .15 * image.height:
            continue
        if not re.fullmatch(r'[₩￦\d\s.,]+원?', word.text) or money(word.text) is None:
            continue
        key = compact(row_text(row[:-1]))
        if len(key) > 12 or any(re.search(pattern, key) for _, pattern in LABELS):
            continue
        if CARD.search(key) or re.search(r'\d{3}|수량|번호|일시|카드|고객|현금|전화', key):
            continue
        if len(row) > 1 and word.left - row[-2].right < image.width * .12:
            continue
        top, bottom = max(0, word.top), min(image.height, word.bottom)
        if bottom <= top:
            continue
        right = min(int(image.width * .64), word.left - 4)
        label, score = read_line(image.crop((0, top, right, bottom)))
        text = compact(label)
        if score >= .82 and len(text) <= 11 and not re.search(r'\d|번호|[A-Z]{5,}', text) and any(
                re.search(pattern, text) for _, pattern in LABELS):
            labels.append(Word(label, score, max(0, right-2), top, right, bottom))
        if len(labels) >= 8:
            break
    merchant = recover_merchant(image, rows, read_line)
    if merchant:
        labels.append(merchant)
    # Bound the extra OCR work. A malformed leading zero is not a usable price.
    uncertain = [row for row in rows if row[-1].score < .9 and row[-1].y >= .15 * image.height
                 and re.fullmatch(r'0[0-9]{2,8}', row[-1].text.strip())]
    if 0 < len(uncertain) <= 2:
        current = extract([*words, *labels])[0]
        replacements = {}
        for row in uncertain:
            candidate = reread_tax_amount(image, row, read_line)
            if candidate and current[candidate.reread] is None:
                replacements[row[-1]] = candidate
        # Two different rows for one field need a human decision.
        if len({w.reread for w in replacements.values()}) == len(replacements):
            words = [replacements.get(w, w) for w in words]
    combined = [*words, *labels]
    extra = aligned_vat_label(image, combined, read_line)
    return [*combined, extra] if extra else combined


def amount_label(label):
    # A blank amount, a standalone “금액” or a few unreadable glyphs carry no tax meaning.
    label = label.removesuffix('원')
    if re.search('할인(?:합계|금액|액|총액)|적립|취소|잔액|포인트|거스름|소계|SUBTOTAL|부가세포함', label):
        return None
    for field, pattern in LABELS:
        if re.search(pattern, label):
            return field
    if label in ('계', '합', '총계', '결제합', '신용카드', '일시불'):
        return 'total'
    if label in ('부가셰', '부가새', '부가새액', '부가', '가세', '부가세금'):
        return 'vat'
    return None


def overlapping_label(words):
    """Handle two OCR boxes on the same printed label. Never infer a number."""
    if len(words) != 2:
        return None
    best, second = sorted(words, key=lambda w: w.score, reverse=True)
    width = min(best.right, second.right) - max(best.left, second.left)
    height = min(best.bottom, second.bottom) - max(best.top, second.top)
    if width < .75 * max(best.right - best.left, second.right - second.left) or height < .5 * min(best.height, second.height):
        return None
    label = compact(best.text)
    # None means distinct columns. An empty label means overlapping, conflicting evidence.
    if re.search(r'\d|할인|적립|취소|잔액|포인트|거스름', compact(row_text(words))):
        return ''
    if compact(second.text) == label:
        return label
    if best.score < .95 or best.score - second.score < .1 or amount_label(compact(second.text)):
        return ''
    return label if any(re.fullmatch(p, label) for _, p in LABELS) else ''


def printed_supply(row):
    """Bind a specific printed supply label to its price, not a count in the same row."""
    text = normalize('NFKC', row_text(row))
    first = re.search(r'\d', text)
    if not first:
        return None
    label = compact(text[:first.start()]).removesuffix('원').removesuffix('W')
    if not re.fullmatch(r'과세(?:물품|상품|대상|물건|매출)?(?:공급)?(?:가액|금액)|공급(?:가액|금액)', label):
        return None
    tail = text[first.start():]
    if not re.fullmatch(r'[\d\s,.원₩Ww]+', tail) or money(text) is None:
        return None
    hits = list(AMOUNT.finditer(tail))
    prices = [h for h in hits if re.search(r'[,.\s]', h[0])
              or tail[h.end():].lstrip().startswith('원')
              or text[:first.start()+h.start()].rstrip().endswith(('₩', 'W', 'w'))]
    if len(hits) > 1:
        # Only a uniquely currency-formatted price can displace a stray counter.
        if len(prices) != 1 or any(len(h[0]) > 2 for h in hits if h is not prices[0]):
            return ()
        hit = prices[0]
    elif hits:
        hit = hits[0]
    else:
        return None
    value = money(hit[0])
    if value is None:
        return None
    offset = first.start() + hit.start()
    for word in row:
        size = len(normalize('NFKC', word.text.strip()))
        if offset < size:
            if offset + len(hit[0]) > size:
                return None
            return (5 if prices else 4), value, word
        offset -= size + 1
    return None


def extract(words):
    values = {k: None for k in ('businessNo', 'merchantName', 'paidOn', 'approvalNo', 'city', *KEYS)}
    amounts = {k: [] for k in KEYS}
    identities = set()
    dates = []
    result_rows = lines(words)
    values['merchantName'] = merchant_name(result_rows)
    check_label = False
    ambiguous_supply = False
    for index, row in enumerate(result_rows):
        text = row_text(row)
        key = compact(text)
        day = parse_date(text)
        if day and not re.search('출력일|발행일|재발행|재출력', key):
            dates.append((bool(re.search('거래|결제|승인|판매|구매', key)), day))
        if '카드번호' not in key:
            identities.update(row_registrations(row, result_rows[index-1] if index else ()))
            city = locate_city(text)
            if city and not values['city']:
                values['city'] = city
        if '카드번호' not in key:
            approval = re.search(r'승인(?:번호|NO)[:： ]*([0-9]{6,10})(?!\d)', key)
            if approval:
                values['approvalNo'] = approval[1]
        if CARD.search(key) or re.search('승인번호|수량|상품명|잔액|할인합계|영수증번호|취소금액|포인트|거스름', key):
            continue
        supply = printed_supply(row)
        if supply is not None:
            if supply:
                amounts['taxableSupply'].append((*supply, row))
            else:
                ambiguous_supply = True
            continue
        for j, word in reversed(list(enumerate(row))):
            amount = money(word.text)
            if amount is None:
                continue
            label = re.sub(r'\d+$', '', compact(row_text(row[:j + 1]).removesuffix('원')))
            if j and re.fullmatch(r'[₩￦Ww\d\s.,원]+', word.text):
                overlap = overlapping_label(row[:j])
                label = overlap if overlap is not None else compact(row_text(row[:j]))
                if overlap is not None and compact(row[0].text) != compact(row[1].text):
                    check_label = True
            field = amount_label(label)
            if not field:
                continue
            priority = 3 if field != 'total' or '결제금액' in label or '승인금액' in label else 2
            # Numeric crops are the only original pixels that may leave the worker.
            amounts[field].append((priority, amount, word, row))
            break
    if len(identities) == 1:
        values['businessNo'] = next(iter(identities))
    elif not identities:
        values['businessNo'] = header_registration(result_rows, values['approvalNo'])
    if dates:
        values['paidOn'] = sorted(dates, key=lambda hit: not hit[0])[0][1]
    evidence = {}
    warnings = []
    rereads = {w.reread for w in words if w.reread}
    if 'merchantName' in rereads:
        warnings.append('다시 읽은 상호를 원본에서 확인하세요.')
    if rereads & {'taxableSupply', 'vat'}:
        warnings.append('다시 읽은 금액이 있습니다. 원본 숫자를 확인하세요.')
    if check_label:
        warnings.append('겹쳐 읽힌 금액 항목이 있습니다. 원본의 항목명을 확인하세요.')
    if ambiguous_supply:
        warnings.append('과세 공급가액 후보가 여러 개입니다. 원본 숫자를 확인하세요.')
    if len(identities) > 1:
        warnings.append('사업자번호 후보가 여러 개입니다.')
    for field, choices in amounts.items():
        if not choices:
            continue
        priority, amount, word, _ = max(choices, key=lambda hit: (hit[0], hit[2].score))
        if len({c[1] for c in choices if c[0] == priority}) > 1:
            warnings.append('같은 항목에 금액 후보가 여러 개입니다.')
            if field == 'taxableSupply':
                continue
        if field == 'taxableSupply' and any(c[1] != amount and c[0] >= 4 for c in choices):
            warnings.append('과세 공급가액의 다른 판독값이 있습니다. 원본 숫자를 확인하세요.')
        if word.score < .8:
            warnings.append('숫자가 흐릿합니다.')
        values[field] = amount
        if re.fullmatch(r'(?:(?:과세물품가액|과세공급가액|공급가액|면세금액|부가세|결제금액|합계)\s*[:：]?)?[₩￦\d,\s.]+원?', word.text) and len(re.sub(r'\D', '', word.text)) <= 8:
            evidence[field] = word
    total, supply, exempt, vat = (values[k] for k in KEYS)
    if total is None:
        warnings.append('총액을 읽지 못했습니다.')
    if None not in (total, supply, vat):
        if supply + vat > total or exempt is not None and supply + vat + exempt != total:
            warnings.append('금액 합계를 원본에서 확인하세요.')
    if any('승인취소' in compact(w.text) or '매출취소' in compact(w.text) for w in words):
        warnings.append('취소 거래 여부를 확인하세요.')
    if warnings:
        values['warning'] = ' '.join(dict.fromkeys(warnings))
    return values, evidence
