import unittest

from fields import Word, extract, locate_city


def read(*rows):
    return extract([Word(token, .91 if '54,546' in token else .99,
                         x * 160, y * 32, x * 160 + 150, y * 32 + 24)
                    for y, row in enumerate(rows) for x, token in enumerate(row)])


class ReceiptAttribution(unittest.TestCase):
    def test_actual_quantity_row_does_not_replace_the_printed_supply(self):
        data, proof = read(
            ('유니클로(과세)', '1', '60,000'),
            ('과세물품', '가액', '54,546'),
            ('가', '세', '5,454'),
            ('결제금액', '60,000'),
        )
        self.assertEqual(data['taxableSupply'], 54546)
        self.assertEqual(data['vat'], 5454)
        self.assertEqual(data['total'], 60000)
        self.assertIn('54,546', proof['taxableSupply'].text)
        self.assertNotIn('warning', data)

    def test_explicit_supply_beats_unrelated_count(self):
        for row in [('과세물품 가액 54,546',), ('과세물품', '가액', '54,546'),
                    ('과세물품 가액', '1', '54,546'), ('과세물품 가액 54,546 1',),
                    ('과세물품 가액', '54,546', '1')]:
            with self.subTest(row=row):
                data, proof = read(('과세', '1'), row, ('부가세', '5,454'), ('합계', '60,000'))
                self.assertEqual(data['taxableSupply'], 54546)
                self.assertEqual(data['vat'], 5454)
                self.assertIsNone(data['exempt'])
                if 'taxableSupply' in proof:
                    self.assertIn('54,546', proof['taxableSupply'].text)

    def test_competing_labels_prefer_printed_price_or_ask_for_review(self):
        for label in ('공급가액', '과세 공급가액', '과세물품 가액'):
            data, proof = read((label, '1'), ('과세물품 가액', '54,546'))
            self.assertEqual(data['taxableSupply'], 54546)
            self.assertEqual(proof['taxableSupply'].text, '54,546')
            self.assertIn('원본', data['warning'])
        for rows in [(('과세물품 가액 54,546 88,000',),),
                     (('과세물품 가액', '54,546'), ('과세 공급가액', '88,000'))]:
            data, proof = read(*rows)
            self.assertIsNone(data['taxableSupply'])
            self.assertNotIn('taxableSupply', proof)
            self.assertIn('후보', data['warning'])

    def test_real_small_prices_and_exempt_are_not_reclassified(self):
        for value in ('1', '0'):
            data, _ = read(('과세물품 가액', value), ('비과세 공급가액', '55,000'))
            self.assertEqual(data['taxableSupply'], int(value))
            self.assertEqual(data['exempt'], 55000)
        self.assertIsNone(read(('과세물품 가액', '-1,000'))[0]['taxableSupply'])

    def test_instruction_is_not_a_location(self):
        for line in ('영수증 및 카드를 반드시', '방문시 영수증 제시', '카드 분실시', '교환시 지참'):
            self.assertIsNone(locate_city(line))
        data, _ = read(('영수증 및 카드를 반드시',), ('주소:경기도고양시덕양구',))
        self.assertEqual(data['city'], '고양시')
        self.assertEqual(locate_city('서울특별시 강남구'), '서울시')
        self.assertEqual(locate_city('제주특별자치도 서귀포시'), '서귀포시')
