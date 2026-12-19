import subprocess
import sys
import unittest
import zipfile
from io import BytesIO
from pathlib import Path

from PIL import Image
from documents import DocumentError
from preview import preview


def jpeg(size, color, orientation=1):
    tags = Image.Exif()
    tags[274] = orientation
    tags[270] = 'synthetic-private-metadata'
    output = BytesIO()
    Image.new('RGB', size, color).save(output, 'JPEG', exif=tags, comment=b'synthetic-private-comment')
    return output.getvalue()


def office(fmt):
    """An external link and a tiny icon precede two photos in reverse media order."""
    stream = BytesIO()
    with zipfile.ZipFile(stream, 'w') as z:
        if fmt == 'pptx':
            z.writestr('ppt/presentation.xml', '<doc xmlns:r="rel"><sldId r:id="s"/></doc>')
            z.writestr('ppt/_rels/presentation.xml.rels', '<rels><r Id="s" Target="slides/slide4.xml"/></rels>')
            drawing = 'ppt/slides/slide4.xml'
            relationships = 'ppt/slides/_rels/slide4.xml.rels'
            media = 'ppt/media/'
        else:
            z.writestr('xl/workbook.xml', '<doc xmlns:r="rel"><sheet r:id="s" name="SYN"/></doc>')
            z.writestr('xl/_rels/workbook.xml.rels', '<rels><r Id="s" Target="worksheets/sheet1.xml"/></rels>')
            z.writestr('xl/worksheets/sheet1.xml', '<doc xmlns:r="rel"><drawing r:id="d"/></doc>')
            z.writestr('xl/worksheets/_rels/sheet1.xml.rels',
                       '<rels><r Id="d" Target="../drawings/drawing1.xml"/></rels>')
            drawing = 'xl/drawings/drawing1.xml'
            relationships = 'xl/drawings/_rels/drawing1.xml.rels'
            media = 'xl/media/'
        z.writestr(drawing, '<root>' + ''.join(
            f'<anchor><pic><blip embed="{key}"/></pic></anchor>'
            for key in ('external', 'icon', 'red', 'blue')) + '</root>')
        z.writestr(relationships, '<rels>'
                   '<r Id="external" TargetMode="External" Target="https://example.invalid/image"/>'
                   '<r Id="icon" Target="../media/icon.jpg"/>'
                   '<r Id="red" Target="../media/b.jpg"/>'
                   '<r Id="blue" Target="../media/a.jpg"/></rels>')
        z.writestr(media + 'a.jpg', jpeg((2400, 1200), 'blue', 6))
        z.writestr(media + 'b.jpg', jpeg((180, 140), 'red'))
        z.writestr(media + 'icon.jpg', jpeg((32, 32), 'white'))
    return stream.getvalue()


def pdf():
    output = BytesIO()
    Image.new('RGB', (160, 200), 'red').save(output, 'PDF', save_all=True,
                                           append_images=[Image.new('RGB', (600, 400), 'blue')])
    return output.getvalue()


class PreviewTests(unittest.TestCase):
    def check_image(self, encoded, channel):
        self.assertNotIn(b'synthetic-private', encoded)
        with Image.open(BytesIO(encoded)) as image:
            self.assertEqual(image.format, 'JPEG')
            self.assertFalse(image.getexif())
            self.assertNotIn('comment', image.info)
            self.assertLessEqual(max(image.size), 2200)
            values = image.getpixel((image.width // 2, image.height // 2))
            self.assertGreater(values[channel], 230)
            self.assertLess(sum(values) - values[channel], 30)
            return image.size

    def test_office_order_orientation_and_metadata(self):
        for fmt in ('pptx', 'xlsx'):
            with self.subTest(fmt=fmt):
                content = office(fmt)
                self.assertEqual(self.check_image(preview(content, fmt, 1), 0), (180, 140))
                self.assertEqual(self.check_image(preview(content, fmt, 2), 2), (1100, 2200))
                with self.assertRaises(DocumentError):
                    preview(content, fmt, 3)

    def test_pdf_pages(self):
        content = pdf()
        self.check_image(preview(content, 'pdf', 1), 0)
        self.check_image(preview(content, 'pdf', 2), 2)
        with self.assertRaises(DocumentError):
            preview(content, 'pdf', 3)

    def test_invalid_inputs(self):
        for fmt, pos in [('png', 1), ('pdf', 0), ('pdf', 101), ('pptx', 181), ('xlsx', 1.5)]:
            with self.assertRaises(DocumentError):
                preview(b'invalid', fmt, pos)
        with self.assertRaises(DocumentError):
            preview(b'', 'pptx', 1)

    def test_binary_cli_and_silent_document_failure(self):
        for fmt, content in [('xlsx', office('xlsx')), ('pptx', b'not a zip'), ('pdf', b'not a pdf')]:
            with self.subTest(fmt=fmt):
                result = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('preview.py')), fmt, '2'],
                                        input=content, capture_output=True, timeout=15, check=False)
                self.assertEqual(result.stderr, b'')
                if fmt == 'xlsx':
                    self.assertEqual(result.returncode, 0)
                    self.check_image(result.stdout, 2)
                else:
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(result.stdout, b'')


if __name__ == '__main__':
    unittest.main()
