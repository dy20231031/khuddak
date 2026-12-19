"""Field extraction independent of the ERP ledger. No card or full OCR output."""
import re
from collections import Counter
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


BIZ = re.compile(r'(?<!\d)(\d{3})[-‐ ](\d{2})[-‐ ](\d{5})(?!\d)')
DATE = re.compile(r'(?<!\d)(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})')
CARD = re.compile(r'(카드번호|회원번호|소유자|카드소지|소지자|가맹점번호|카드사용자|카드사명|카드주|카드명|고객명|주문번호|카드명의|대표자|단말기번호|CREDITCARDNO|CARDNO)')
KEYS = ('total', 'taxableSupply', 'exempt', 'vat')
AMOUNT = re.compile(r'(?<![\d.,\-])(?:\d{1,3}(?:[,.\s]\d{3}){1,3}|\d{1,9})(?![\d.,\-])')
LABELS = [
    ('exempt', r'(?:부가세)?(?:비과세|면세|불과세)(?:품목|상품|물품|대상)?(?:금액|가액|합계|액|물품가)?$'),
    ('taxableSupply', r'(?:과세(?:대상|상품|물품|물건)?(?:공급가액|공급금액|금액|가액|합계|상품가|액|매출|물품가)|공급가액|공급금액|과표금액|과세표준|세전금액|과세가|공급가|과세)$'),
    ('vat', r'(?:부가가치세|부가세액|부가세|부가가치세액|부과세|세액|VAT|TAX)$'),
    ('total', r'(?:총결제금액|승인금액|결제금액|지불금액|결제합계|결제액|청구금액|판매금액|합계금액|총금액|총액|받을금액|총합계|최종금액|총지불액|합계|카드결제|GRANDTOTAL|TOTAL)$'),
]


def money(text):
    raw = normalize("NFKC", text).strip()
    if re.search(r'\d\s*[-/]\s*\d|[*×]\d{3,}|[−-]\s*\d', raw):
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


def business(text):
    clean = normalize('NFKC', text)
    if CARD.search(compact(clean)) and '사업' not in clean:
        return None
    m = BIZ.search(clean)
    if m:
        return '-'.join(m.groups())
    m = re.search(r'(?:사업자(?:등록)?(?:번호)?|사업번호|사업자NO|사업자등록NO)[:#]*(\d{10})(?!\d)', compact(clean))
    if not m and re.fullmatch(r'[1-9]\d{9}', clean.strip()) and not clean.strip().startswith('01'):
        m = re.fullmatch(r'(\d{10})', clean.strip())
    if m:
        digits = m[1]
        return f'{digits[:3]}-{digits[3:5]}-{digits[5:]}'
    return None


def store_name(text, near_top):
    normalized = normalize("NFKC", text).strip(' :-*[]')
    label = compact(normalized)
    if CARD.search(label) or re.search(r'주소|대표|사업자|영수증|전화|연락처|객명|명의|매출표|메모|안내|TEL|휴대폰|결제수단', label):
        return None
    m = re.match(r'^(?:상\s*호(?:\s*명)?|가맹점(?:\s*명)?|매장명|거래처|판매점|업체명|점포명)\s*[:：]?\s*(.{2,40})$', normalized)
    if m:
        value = m[1].strip()
    elif near_top and re.search(r'(?:점|마트|주유소|식당|상사|문구|카페|커피|상점|호텔|편의점|약국|스토어|베이커리|음식점|세탁소|서비스|주식회사)$', normalized):
        value = normalized
    else:
        return None
    if not re.search('[가-힣a-zA-Z]', value) or re.search(r'\d{4}|[*@]|번호|대표|카드|금액|주소|결제|개인|고객', value):
        return None
    return value[:40]


def locate_city(text):
    m = re.search(r'(서울|부산|인천|대구|광주|대전|울산|세종)(?:특별자치시|특별시|광역시|시|\s)', text)
    if m:
        return m[1] + '시'
    m = re.search(r'(?:^|\s|도|주소:)([가-힣]{2,5}시)(?=\s|[가-힣]+구)', text)
    return m[1] if m and '일시' not in m[1] else None


def recover_labels(image, words, read_line):
    """Read the printed label next to a detached price without guessing a missing amount."""
    if not read_line or not words:
        return words
    labels = []
    for row in lines(words):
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
    return [*words, *labels]


def extract(words):
    values = {k: None for k in ('businessNo', 'merchantName', 'paidOn', 'approvalNo', 'city', *KEYS)}
    amounts = {k: [] for k in KEYS}
    identities = Counter()
    dates = []
    result_rows = lines(words)
    for index, row in enumerate(result_rows):
        text = row_text(row)
        key = compact(text)
        day = parse_date(text)
        if day and not re.search('출력일|발행일|재발행|재출력', key):
            dates.append((bool(re.search('거래|결제|승인|판매|구매', key)), day))
        if '카드번호' not in key:
            number = business(text) or next((n for w in row if (n := business(w.text))), None)
            if number:
                identities[number] += 2 if '사업' in key else 1
            city = locate_city(text)
            if city and not values['city']:
                values['city'] = city
        if not values['merchantName']:
            for candidate in [text, *(w.text for w in row)]:
                name = store_name(candidate, index < min(9, len(result_rows) // 2 + 1))
                if name:
                    values['merchantName'] = name
                    break
        if '카드번호' not in key:
            approval = re.search(r'승인(?:번호|NO)[:： ]*([0-9]{6,10})(?!\d)', key)
            if approval:
                values['approvalNo'] = approval[1]
        if CARD.search(key) or re.search('승인번호|수량|상품명|잔액|할인합계|영수증번호|취소금액', key):
            continue
        for j, word in reversed(list(enumerate(row))):
            amount = money(word.text)
            if amount is None:
                continue
            label = re.sub(r'\d+$', '', compact(row_text(row[:j + 1]).removesuffix('원')))
            if j and re.fullmatch(r'[₩￦Ww\d\s.,원]+', word.text):
                label = compact(row_text(row[:j]))
            matches = [(k, re.search(pattern, label)) for k, pattern in LABELS]
            field = next((k for k, hit in matches if hit), None)
            if not field and label in ('계', '합', '총계', '결제합', '신용카드', '일시불'):
                field = 'total'
            if not field and label in ('부가셰', '부가새', '부가새액', '부가', '가세', '부가세금'):
                field = 'vat'
            if not field:
                continue
            priority = 3 if field != 'total' or '결제금액' in label or '승인금액' in label else 2
            # Numeric crops are the only original pixels that may leave the worker.
            amounts[field].append((priority, amount, word, row))
            break
    if identities:
        values['businessNo'] = identities.most_common(1)[0][0]
    if dates:
        values['paidOn'] = sorted(dates, key=lambda hit: not hit[0])[0][1]
    evidence = {}
    warnings = []
    if len(identities) > 1:
        warnings.append('사업자번호 후보가 여러 개입니다.')
    for field, choices in amounts.items():
        if not choices:
            continue
        priority, amount, word, _ = max(choices, key=lambda hit: (hit[0], hit[2].score))
        if len({c[1] for c in choices if c[0] == priority}) > 1:
            warnings.append('같은 항목에 금액 후보가 여러 개입니다.')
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
