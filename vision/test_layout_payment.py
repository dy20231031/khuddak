"""Sideways payment areas must not turn reference numbers into merchant IDs."""
import unittest

from fields import Word, extract
from layout import header_angle, identity, split


def sideways_block(y, labels, x=10):
    return [Word(text, .98, x + i*21, y, x + i*21 + 16, y + 160)
            for i, text in enumerate(labels)]


class PaymentAreaTests(unittest.TestCase):
    def test_sideways_payment_keeps_date_and_product_evidence(self):
        labels = ['신용카드', '상품', '1234567890', '거래일 2026-12-19', '0987654321', '수량']
        slip = sideways_block(10, labels)
        self.assertTrue(identity(slip))
        self.assertIsNone(extract(slip)[0]['businessNo'])
        self.assertEqual(header_angle(slip), 90)
        self.assertEqual(header_angle(sideways_block(10, labels[::-1])), 270)
        self.assertEqual(len(split(slip + sideways_block(210, labels), (0, 0, 160, 400))), 2)

    def test_long_identifiers_are_not_enough(self):
        labels = ['신용카드', '1234567890', '0987654321', '상세', '카드결제', '수량']
        self.assertFalse(identity(sideways_block(10, labels)))
        self.assertFalse(identity(sideways_block(10, labels + ['결제 내역'] * 14)))
        self.assertTrue(identity(sideways_block(10, labels + ['상품 내역'] * 13 + ['2,300원'])))

    def test_upright_columns_need_distinct_payment_and_product_evidence(self):
        labels = ['신용카드', '1234567890', '0987654321', '거래일 2026-12-19', '구매 상품', '2,300원']
        left = [Word(text, .99, 10, i * 25, 210, i * 25 + 20)
                for i, text in enumerate(labels + ['품명'] * 12)]
        right = [Word(text, .99, 290, i * 25, 490, i * 25 + 20)
                 for i, text in enumerate(['영수증', '거래일 2026-12-19', '품목', '합계', '4,500원', '승인번호'])]
        self.assertEqual(len(split(left + right, (0, 0, 500, 500))), 2)
        self.assertIsNone(extract(left)[0]['businessNo'])
        for i in (0, 1, 3, 4, 5):
            changed = left.copy()
            changed[i] = Word('참고', .99, 10, i * 25, 210, i * 25 + 20)
            self.assertFalse(identity(changed))

    def test_approval_footer_does_not_create_a_second_receipt(self):
        header = ['사업자등록번호 123-45-67890', '판매일 2026-12-19', '상품', '부가세', '합계', '16,000원']
        footer = ['승인번호', '1234567890', '카드번호', '0000****', '승인일 2026-12-19', '결제금액 16,000원']
        words = [Word(text, .99, 10, y + i*24, 230, y + i*24 + 18)
                 for y, labels in ((10, header), (230, footer)) for i, text in enumerate(labels)]
        self.assertEqual(len(split(words, (0, 0, 250, 400))), 1)
