"""Receipt evidence recovery using only synthetic shapes and mock line recognition."""
import unittest

from PIL import Image
from fields import Word, extract, recover_labels, aligned_vat_label


def recognize(rows, responses):
    image = Image.new('RGB', (720, 860), 'white')
    answers = iter(responses)
    calls = []

    def reader(fragment):
        calls.append(fragment.size)
        return next(answers, ('', 0.0))

    result, evidence = extract(recover_labels(image, rows, reader))
    return result, evidence, calls


def amount_row(label='공급금액', raw='0123', score=.82, y=250):
    return [Word(label, .99, 30, y, 190, y+30), Word(raw, score, 290, y, 390, y+30)]


class AmountEvidence(unittest.TestCase):
    def test_aligned_tax_labels_keep_the_printed_digits_and_original_box(self):
        words = amount_row(raw='7,654', score=.99) + amount_row('판독불가', '763', .99, 280)
        total = amount_row('합계', '8,417', .99, 340)
        # The first wide pass misses the label. The two narrow crops agree.
        answers = [('', 0), ('부 가 세', .97), ('부가세', .96), ('', .0)]
        values, proof, calls = recognize(words + total, answers)
        self.assertEqual((values['taxableSupply'], values['vat']), (7654, 763))
        self.assertEqual(proof['vat'], words[-1])
        self.assertIn('다시 읽은 금액', values['warning'])
        self.assertLessEqual(len(calls), 4)
        self.assertIsNone(values['exempt'])
        for price in ('8,416', '8,418'):
            result, _, _ = recognize(words + amount_row('합계', price, .99, 340), answers)
            self.assertIsNone(result['vat'])
        mixed = words + amount_row('면세금액', '100', .99, 310) + amount_row('합계', '8,517', .99, 340)
        result, _, _ = recognize(mixed, answers)
        self.assertEqual((result['vat'], result['exempt']), (763, 100))

    def test_aligned_tax_labels_require_two_clear_agreeing_views(self):
        image = Image.new('RGB', (720, 860), 'white')
        words = amount_row(raw='7,654', score=.99) + amount_row('판독불가', '763', .99, 280)
        words += amount_row('합계', '8,417', .99, 340)
        for answers in ([('부가세', .99), ('', .1), ('', .0)],
                        [('부가세', .99), ('부가세', .97), ('면세', .95)],
                        [('부가세', .99), ('VAT', .99), ('', .0)],
                        [('부가세', .9)] * 3, [('할인', .99)] * 3):
            stream = iter(answers)
            self.assertIsNone(aligned_vat_label(image, words, lambda crop: next(stream)))

    def test_aligned_tax_label_cannot_claim_other_rows_or_existing_zero(self):
        image = Image.new('RGB', (720, 860), 'white')
        supply = amount_row(raw='7,654', score=.99)
        unclear = amount_row('불명', '765', .99, 280)
        for rows in (supply + amount_row('합계', '765', .99, 280),
                     supply + amount_row('할인액', '765', .99, 280),
                     supply + amount_row('면세', '765', .99, 280),
                     supply + amount_row('불명', '765', .71, 280),
                     supply + amount_row('불명', '765', .99, 340),
                     supply + unclear + amount_row('부가세', '0', .99, 340)):
            self.assertIsNone(aligned_vat_label(image, rows + amount_row('합계', '8,419', .99, 400),
                                                lambda crop: ('부가세', .99)))

    def test_same_number_and_exact_label_in_both_views(self):
        for label, field, price in [('공급금액', 'taxableSupply', '7,654'), ('부가세', 'vat', '765')]:
            with self.subTest(field=field):
                result, proof, calls = recognize(amount_row(label), [(price, .98), (label+' '+price, .96)])
                self.assertEqual(result[field], int(price.replace(',', '')))
                self.assertIn('다시 읽은 금액', result['warning'])
                self.assertEqual(proof[field].text, price)
                self.assertEqual(calls, [(100, 30), (360, 30)])
                self.assertIsNone(result['exempt'])

    def test_never_accept_conflicting_unclear_or_unlabeled_values(self):
        for row in [('공급금액 7,655', .99), ('부가세 7,654', .99), ('공급금액 7,654', .80),
                    ('공급금액 -7,654', .99), ('7,654', 1.0), ('승인번호 7654', .99)]:
            result, _, _ = recognize(amount_row(), [('7,654', .99), row])
            self.assertIsNone(result['taxableSupply'])
        for words in [amount_row('금액'), amount_row('카드번호'), amount_row(raw='-654'),
                      amount_row(raw='07.654'), amount_row(score=.99)]:
            result, _, calls = recognize(words, [('7,654', .99), ('공급금액 7,654', .99)])
            self.assertIsNone(result['taxableSupply'])
            self.assertEqual(calls, [])

    def test_ambiguous_repeated_tax_labels_are_not_resolved(self):
        rows = amount_row() + amount_row(y=350)
        answers = [('7,654', .99), ('공급금액 7,654', .99), ('1,234', .99), ('공급금액 1,234', .99)]
        result, _, calls = recognize(rows, answers)
        self.assertIsNone(result['taxableSupply'])
        self.assertEqual(len(calls), 4)

    def test_existing_amount_and_zero_have_priority(self):
        for price in ['0', '7000']:
            rows = amount_row() + amount_row(raw=price, score=.99, y=350)
            result, _, _ = recognize(rows, [('7,654', .99), ('공급금액 7,654', .99)])
            self.assertEqual(result['taxableSupply'], int(price))


class MerchantEvidence(unittest.TestCase):
    rows = [Word('POS-001', .99, 470, 120, 670, 152),
            Word('000-00-00000', .99, 50, 180, 390, 210)]

    def test_missing_left_column_requires_two_identical_merchant_headings(self):
        title = ('점명 합성지점', .95)
        item, _, calls = recognize(self.rows, [title, title])
        self.assertEqual(item['merchantName'], '합성지점')
        self.assertEqual(len(calls), 2)
        self.assertIn('다시 읽은 상호', item['warning'])
        for other in [('점명 다른지점', .99), ('점명 합성지점', .78), ('합성지점', .99),
                      ('대표자 가상인', .99), ('점명 합성지점 대표자 가상인', .99)]:
            item, _, _ = recognize(self.rows, [title, other])
            self.assertIsNone(item['merchantName'])

    def test_no_extra_work_for_identified_store_or_missing_registration(self):
        for rows, expected in [(self.rows[:1], None), (self.rows + [Word('예시마트', .99, 0, 5, 160, 45)], '예시마트')]:
            item, _, calls = recognize(rows, [])
            self.assertEqual(item['merchantName'], expected)
            self.assertEqual(calls, [])
