import io
import unittest
import zipfile
from PIL import Image
from fields import Word, extract, business, money, recover_labels
from layout import split
from documents import pictures, DocumentError
from worker import crops


def words(rows, offset=0):
    return [Word(value, .99, offset + x * 250, y * 28 + 10, offset + x * 250 + 130, y * 28 + 39)
            for y, row in enumerate(rows) for x, value in enumerate(row)]


sample = [('가상편의점',), ('사업자번호', '123-45-67890'), ('서울시 가상구',),
          ('거래일시', '2026/12/19 15:22'), ('과세 물품가액', '10,000'), ('부"가세', '1,000'),
          ('면세금액', '5,000'), ('합계', '16,000원'), ('승인번호', '00001234')]


class OCRTests(unittest.TestCase):
    def test_city_from_address_only(self):
        from fields import locate_city
        for address, expected in [
            ('주소:경기도수원시영통구 가상로', '수원시'), ('부산광역시 해운대구', '부산시'),
            ('세종특별자치시 가상동', '세종시'), ('강원특별자치도 원주시', '원주시'),
            ('전북특별자치도전주시완산구', '전주시'), ('서울 강남구 가상길', '서울시'),
            ('결제일시 2026-12-19', None), ('서울 마트', None), ('결제시 포인트', None),
        ]:
            self.assertEqual(locate_city(address), expected)

    def test_fields(self):
        data, proof = extract(words(sample + [('카드번호', '0000-0000-0000-0000'), ('대표자', '가상인')]))
        self.assertEqual(data, dict(merchantName='가상편의점', city='서울시', paidOn='2026-12-19',
                                   approvalNo='00001234', businessNo='123-45-67890', taxableSupply=10000,
                                   vat=1000, total=16000, exempt=5000))
        self.assertEqual(set(proof), {'total', 'taxableSupply', 'vat', 'exempt'})
        snippets = crops(Image.new('RGB', (500, 500), 'white'), proof)
        self.assertTrue(all(s.startswith('data:image/png;base64,') for s in snippets.values()))

    def test_zero_missing_and_untrusted_numbers(self):
        data, _ = extract(words([('부가세', '0'), ('합계 16,000',), ('결제일', '2026-02-30'),
                                 ('카드번호', '0000-1111-2222-3333'), ('카드소지자', '가상인')]))
        self.assertEqual(data['total'], 16000)
        self.assertEqual(data['vat'], 0)
        for field in ('taxableSupply', 'exempt', 'approvalNo', 'paidOn', 'businessNo', 'merchantName'):
            self.assertIsNone(data[field])
        self.assertIsNone(money('-3,600'))
        self.assertIsNone(business('카드번호 000-00-00000'))
        self.assertIsNone(money('010-1234-5678'))

    def test_two_receipts_and_label_columns(self):
        self.assertEqual(len(split(words(sample), (0, 0, 420, 300))), 1)
        self.assertEqual(len(split(words(sample) + words(sample, 480), (0, 0, 900, 300))), 2)

    def test_warning(self):
        result, _ = extract(words(sample + [('결제금액', '17,000')]))
        self.assertIn('warning', result)
        self.assertIn('warning', extract([])[0])

    def test_missing_printed_label_requires_visible_evidence(self):
        ws = [Word('5,000원', .99, 340, 180, 430, 220)]
        paper = Image.new('RGB', (480, 400), 'white')
        for answer, expected in [(('면세금액', .97), 5000), (('면세금액', .30), None),
                                 (('카드번호', .99), None), (('', .99), None)]:
            recovered = recover_labels(paper, ws, lambda _: answer)
            self.assertEqual(extract(recovered)[0]['exempt'], expected)

    def test_document_formats(self):
        photo = io.BytesIO()
        Image.new('RGB', (240, 320), 'white').save(photo, 'PNG')
        with self.assertRaises(DocumentError):
            list(pictures(b'', 'png'))
        self.assertEqual(len(list(pictures(photo.getvalue(), 'jpg'))), 1)
        with self.assertRaises(DocumentError):
            list(pictures(photo.getvalue(), 'docx'))

    def test_embedded_slide_not_unused_or_external_media(self):
        content = io.BytesIO()
        im = io.BytesIO()
        Image.new('RGB', (140, 220), 'white').save(im, format='PNG')
        with zipfile.ZipFile(content, 'w') as archive:
            archive.writestr('ppt/presentation.xml', '<doc xmlns:r="rel"><sldId id="117" r:id="s"/></doc>')
            archive.writestr('ppt/_rels/presentation.xml.rels', '<refs><r Id="s" Target="slides/slide4.xml"/></refs>')
            archive.writestr('ppt/slides/slide4.xml', '<root><pic><blip embed="x"/></pic><pic><blip embed="y"/></pic></root>')
            archive.writestr('ppt/slides/_rels/slide4.xml.rels', '<refs><r Id="x" Target="../media/a.png"/><r Id="y" TargetMode="External" Target="https://example.invalid/photo"/></refs>')
            archive.writestr('ppt/media/a.png', im.getvalue())
            archive.writestr('ppt/media/b.png', im.getvalue())
        photos = list(pictures(content.getvalue(), 'pptx'))
        self.assertEqual(len(photos), 1)
        self.assertEqual(photos[0].location, '슬라이드 1 · 사진 1')


if __name__ == '__main__':
    unittest.main()
