"""Synthetic field-level regression tests. Run with unittest discover -s vision."""
import unittest
from fields import Word, extract


def parse(*rows):
    words = [Word(value, .99, 40 + col * 240, i * 48, 200 + col * 240, i * 48 + 32)
             for i, row in enumerate(rows) for col, value in enumerate(row)]
    return extract(words)[0]


class MerchantLabels(unittest.TestCase):
    def test_seller_labels_and_order_location(self):
        for label in ('판매자 상호', '판매처 상호명', '공급자상호', '가맹점 상호', '사업자명', '상점명'):
            with self.subTest(label=label):
                self.assertEqual(parse((label, '합성(주)'))['merchantName'], '합성(주)')
        self.assertEqual(parse(('주문 매장: 예시상회',))['merchantName'], '예시상회')
        self.assertEqual(parse(('매장: 예시상회',))['merchantName'], '예시상회')
        for labels in [('판매자 상호', '대표자: 합성인'), ('결제매장 안내',), ('사용매장: 주소',),
                       ('판매자상호', '전화번호 010-0000-0000'), ('대표자', '예시마트')]:
            self.assertIsNone(parse(labels)['merchantName'])

    def test_outlet_code_only_on_distinct_branch_headings(self):
        self.assertEqual(parse(('합성유통 예시점12345',))['merchantName'], '합성유통 예시점')
        for text in ('예시상호12345', '합성 예시점1234567890', '대표자 예시점12345', '가맹점12345'):
            self.assertIsNone(parse((text,))['merchantName'])

    def test_labeled_name_precedes_generic_heading(self):
        for label in ('상 호 명', '가맹점명', '점명', '업체명', '매장명', '점포명'):
            with self.subTest(label=label):
                receipt = parse(('고객용 영수증',), ('가맹점',), (label, '합성가게', '대표자', '가상인'),
                                ('사업자번호', '000-00-00001'))
                self.assertEqual(receipt['merchantName'], '합성가게')

    def test_name_and_contact_on_same_line(self):
        for field in ('상호명: 합성가게  TEL 000-0000-0000', '[상호] 합성가게  대표자 가상인',
                      '점명 : 합성가게  사업자번호 000-00-00000'):
            with self.subTest(field=field):
                self.assertEqual(parse((field,))['merchantName'], '합성가게')

    def test_never_use_header_or_person_as_merchant(self):
        for row in [('가맹점',), ('점명',), ('사업장 주소', '합성로 101'), ('대표자', '합성지점'),
                    ('고객명', '합성지점'), ('대표', '가상인'), ('거래처', '000-0000-0000'),
                    ('가맹점 번호', '0000000000'), ('카드소지자', '합성지점'),
                    ('상호', '합성시 가상구 예시동'), ('매장명', '가상동 11-1')]:
            with self.subTest(row=row):
                self.assertIsNone(parse(row, ('사업자번호', '000-00-00000'))['merchantName'])

    def test_example_fields_and_zero_prefixes(self):
        item = parse(('예시마트', '합성 영수증'), ('사업자번호', '000-00-10001'), ('거래일자', '2026-12-19'),
                     ('승인번호', '00001234'), ('과세물품가액', '10,000원'), ('면세금액', '5,000원'),
                     ('부가세', '1,000원'), ('합계', '16,000원'))
        self.assertEqual(item, dict(merchantName='예시마트', businessNo='000-00-10001', approvalNo='00001234',
                                    paidOn='2026-12-19', total=16000, taxableSupply=10000,
                                    exempt=5000, vat=1000, city=None))

    def test_legal_heading_and_shop_label_outweigh_other_columns(self):
        item = parse(('(주)합성유통', 'CASHDESK-1'), ('사업자번호', '000-00-00000'))
        self.assertEqual(item['merchantName'], '(주)합성유통')
        item = parse(('(주)합성유통',), ('점명 합성지점', '판매코드0001'), ('사업자번호', '000-00-00000'))
        self.assertEqual(item['merchantName'], '합성지점')

    def test_wordmark_requires_clear_print_and_nearby_registration(self):
        def read(title, score, registration):
            return extract([Word(title, score, 0, 0, 320, 70),
                            Word(registration, .99, 0, 90, 200, 115),
                            Word('합계', .99, 0, 125, 125, 150),
                            Word('800', .99, 220, 125, 270, 150)])[0]['merchantName']
        self.assertEqual(read('DEMO LAB', .99, '000-00-00000'), 'DEMO LAB')
        self.assertIsNone(read('RECEIPT', .99, '000-00-00000'))
        self.assertIsNone(read('DEMO LAB', .50, '000-00-00000'))
        self.assertIsNone(read('DEMO LAB', .99, '안내'))


class AmountLabels(unittest.TestCase):
    def test_precise_labels_and_won_suffix(self):
        data = parse(('비과세 공급가액(원)', '5,000'), ('과세 매출액', '10,000'),
                     ('부가세 합계', '1,000'), ('승인액', '16,000'))
        self.assertEqual((data['exempt'], data['taxableSupply'], data['vat'], data['total']),
                         (5000, 10000, 1000, 16000))

    def test_never_backfill_missing_or_negative_amounts(self):
        data = parse(('금액', '10,000'), ('부가세', '1,000'), ('승인금액', '11,000'))
        self.assertIsNone(data['taxableSupply'])
        self.assertIsNone(data['exempt'])
        for row in [('합계', '1,000-'), ('할인 합계금액', '1,000'), ('포인트 합계', '1,000'),
                    ('승인취소금액', '1,000'), ('SUBTOTAL', '1,000')]:
            with self.subTest(row=row):
                self.assertIsNone(parse(row)['total'])

    def test_overlapping_labels_require_review(self):
        def read(second):
            return extract([Word('승인금액', .99, 5, 5, 200, 45),
                            Word(second, .78, 6, 6, 198, 42),
                            Word('10,000원', .99, 240, 5, 349, 44)])[0]
        data = read('판독오류')
        self.assertEqual(data['total'], 10000)
        self.assertIn('warning', data)
        conflict = read('부가세')
        self.assertIsNone(conflict['total'])
        self.assertIsNone(conflict['vat'])
        self.assertIsNone(read('할인')['total'])
