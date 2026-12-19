"""Registration numbers require local evidence. All examples are synthetic."""
import unittest

from fields import Word, business, extract


def row(*labels, y=0):
    return [Word(label, .98, x * 160, y, x * 160 + 135, y + 24) for x, label in enumerate(labels)]


class RegistrationTests(unittest.TestCase):
    def test_no_unlabelled_ten_digit_guess(self):
        for digits in ('1234567890', '0000012345', '0101234567'):
            self.assertIsNone(business(digits))
            self.assertIsNone(extract(row(digits))[0]['businessNo'])

    def test_other_field_labels_are_never_registration_evidence(self):
        for label in ('승인번호', '승인NO', '가맹점번호', '가맹점 NO', '회원번호', '전화번호',
                      'TEL', '휴대폰', 'FAX', '연락처', '주문번호', '카드번호', '단말기번호'):
            for digits in ('1234567890', '123-45-67890'):
                for words in (row(label, digits), row(label + ' ' + digits), row(label) + row(digits, y=31)):
                    with self.subTest(label=label, digits=digits):
                        self.assertIsNone(extract(words)[0]['businessNo'])

    def test_approval_stays_an_approval_and_labels_are_local(self):
        item = extract(row('승인번호', '1234567890'))[0]
        self.assertEqual(item['approvalNo'], '1234567890')
        self.assertIsNone(item['businessNo'])
        for words in (row('승인번호', '123-45-67890', '사업자번호', '0000012345'),
                      row('사업자번호', '0000012345', '가맹점번호', '1234567890')):
            self.assertEqual(extract(words)[0]['businessNo'], '000-00-12345')
        for words in (row('사업자번호', '승인번호', '1234567890'),
                      row('사업자번호', '가맹점번호', '123-45-67890'),
                      row('사업자번호', '12345', '67890'),
                      row('사업자번호', '12345678901'),
                      row('사업자번호') + [Word('1234567890', .98, 1050, 0, 1210, 24)]):
            self.assertIsNone(extract(words)[0]['businessNo'])

    def test_printed_registration_formats_and_zeroes_survive(self):
        for words in (row('사업자등록번호', '0000012345'), row('사업자 No.', '0000012345'),
                      row('사업자', '등록번호', '000-00-12345'), row('사 업 자 번 호 : 0000012345'),
                      row('사업자등록번호 000 - 00 - 12345'), row('000-00-12345'),
                      row('사업자번호', '000', '00', '12345'),
                      row('000-00-12345', 'TEL 010-0000-0000')):
            self.assertEqual(extract(words)[0]['businessNo'], '000-00-12345')

    def test_competing_registration_numbers_need_review(self):
        item = extract(row('사업자번호', '0000012345') + row('사업자번호', '2222233333', y=46))[0]
        self.assertIsNone(item['businessNo'])
        self.assertIn('사업자번호 후보', item['warning'])

    def test_unlabelled_header_needs_position_address_and_valid_check_digit(self):
        def scan(number='1234567891', caption='합성예시마트', address='합성시 예시구 예시로 12',
                 left='예시', score=.99, other='거래일 2026-12-19', extra='승인번호 00001111'):
            words = row(caption) + row(left, y=31) + [Word(number, score, 178, 31, 312, 55)]
            for i, text in enumerate((address, other, '품목', '합계 1,000', '카드결제', extra), 2):
                words.extend(row(text, y=31*i))
            return extract(words)[0]['businessNo']
        self.assertEqual(scan(), '123-45-67891')
        self.assertEqual(scan(address='합성시 예시구 예시로'), '123-45-67891')
        for options in ({'number': '1234567890'}, {'address': '판매 합계 1,000'}, {'score': .7},
                        {'other': '9876543215'}, {'extra': '승인번호 1234567891'},
                        {'caption': '승인번호'}, {'caption': '가맹점번호'}, {'left': '회원번호'},
                        {'caption': '일반 문구'}, {'caption': '승인번호', 'left': '합성예시마트'},
                        {'address': '결제일시 2026-12-19'}, {'address': '상품 구매시 안내'},
                        {'left': '전화'}, {'left': 'TEL'}, {'left': '카드번호'}):
            with self.subTest(options=options):
                self.assertIsNone(scan(**options))
        self.assertIsNone(extract(row('1234567891'))[0]['businessNo'])
        self.assertIsNone(business('1234567891'))
