import unittest

from PIL import Image

from fields import Word
from layout import regions, split


def sideways(x, y, index):
    # Text runs vertically. The short edge of a word estimates the line height.
    labels = ('영수증', f'사업자번호 123-45-{10000 + index}', '거래일 2026-12-19',
              '상품', '부가세', '합계 1,100', '승인번호', '거래 완료')
    return [Word(text, .98, x + 21 * i, y, x + 21 * i + 16, y + 160)
            for i, text in enumerate(labels)]


class LayoutTests(unittest.TestCase):
    def test_dense_grid_of_sideways_receipts(self):
        cells = [sideways(10 + 179 * col, 10 + 171 * row, row * 2 + col)
                 for row in range(3) for col in range(2)]
        groups = split(sum(cells, []), (0, 0, 362, 525))
        self.assertCountEqual([frozenset(g) for g, _ in groups], [frozenset(c) for c in cells])
        for words, (x, y, right, bottom) in groups:
            self.assertTrue(all(x <= w.left <= w.right <= right and y <= w.top <= w.bottom <= bottom
                                for w in words))

    def test_single_rotated_receipt_with_repeated_payment_details(self):
        first = sideways(10, 10, 0)
        footer = [Word(text, .99, 220 + 23 * i, 10, 237 + 23 * i, 170) for i, text in enumerate(
            ('카드', '승인번호', '00001234', '승인일 2026-12-19', '결제금액', '1,100원'))]
        self.assertEqual(len(split(first + footer, (0, 0, 380, 190))), 1)

    def test_repeated_merchant_date_and_amount_in_an_upright_footer(self):
        rows = ['영수증', '123-45-67890', '거래일 2026-12-19', '합계', '2,300원', '부가세']
        footer = ['사업자 123-45-67890', '거래일 2026-12-19', '결제금액', '2,300원', '신용카드', '안내']
        items = [Word(t, .99, 10, start + i * 24, 200, start + i * 24 + 18)
                 for start, labels in ((10, rows), (220, footer)) for i, t in enumerate(labels)]
        self.assertEqual(len(split(items, (0, 0, 220, 385))), 1)

    def test_same_merchant_and_day_with_two_independent_approvals(self):
        labels = ['사업자 123-45-67890', '거래일 2026-12-19', '합계', '2,300원', '신용카드']
        items = [Word(t, .99, 10, start + i * 24, 200, start + i * 24 + 18)
                 for start, code in ((10, '00000001'), (220, '00000002'))
                 for i, t in enumerate(labels + ['승인번호 ' + code])]
        self.assertEqual(len(split(items, (0, 0, 220, 385))), 2)

    def test_mixed_rotation_and_partial_merchant_label(self):
        first = sideways(10, 10, 0)
        labels = ['사업자번호', '신용카드', '품목', '부가세', '합계', '2,300원']

        def check(expected):
            second = [Word(text, .98, 20, 210 + i * 20, 175, 226 + i * 20)
                      for i, text in enumerate(labels)]
            self.assertEqual(len(split(first + second, (0, 0, 200, 350))), expected)

        check(2)
        labels[-1] = '00012345'  # An arbitrary number is not a price.
        check(1)
        labels[-1], labels[1] = '2,300원', '상품코드'
        check(1)

    def test_numbers_alone_are_not_a_second_receipt(self):
        codes = [Word(str(1000 + i), .99, 10 + 21 * i, 230, 26 + 21 * i, 370)
                 for i in range(8)]
        self.assertEqual(len(split(sideways(10, 10, 0) + codes, (0, 0, 200, 390))), 1)

    def test_regions_reorients_each_crop_once_and_respects_multi(self):
        page = Image.new('RGB', (1200, 740), 'white')
        items = sideways(70, 60, 0) + sideways(70, 350, 1)
        calls = []

        def read(image):
            calls.append(image.size)
            return items if len(calls) == 1 else []

        parts = list(regions(page, read))
        self.assertEqual(len(parts), 2)
        self.assertEqual(len(calls), 3)
        self.assertTrue(all(crop.height > crop.width and suffix for crop, _, suffix in parts))
        calls.clear()
        self.assertEqual(list(regions(page, read, multi=False)), [(page, items, '')])
        self.assertEqual(calls, [page.size])


if __name__ == '__main__':
    unittest.main()
