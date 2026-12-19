"""Read receipt images in document order, using internal relationships only."""
from dataclasses import dataclass
from io import BytesIO
import posixpath as path
from urllib.parse import unquote
import zipfile
from defusedxml import ElementTree as ET
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 32_000_000
MAX_BYTES = 40 << 20
MAX_ITEMS = 180


class DocumentError(Exception):
    pass


@dataclass
class Picture:
    image: Image.Image
    location: str
    # Whole pages and photographed sheets can contain multiple receipts.
    multi: bool = False


def decode(content):
    with Image.open(BytesIO(content), formats=('PNG', 'JPEG', 'WEBP', 'TIFF', 'BMP')) as raw:
        if raw.width * raw.height > Image.MAX_IMAGE_PIXELS:
            raise DocumentError('사진 해상도가 너무 높습니다. 3,200만 화소 이하로 줄여 주세요.')
        image = ImageOps.exif_transpose(raw)
        if image.mode in ('RGBA', 'LA', 'P'):
            rgba = image.convert('RGBA')
            bg = Image.new('RGB', image.size, 'white')
            bg.paste(rgba, mask=rgba.getchannel('A'))
            image = bg
        return image.convert('RGB')


def tag(node):
    return node.tag.split('}')[-1]


def attr(node, name):
    return next((v for k, v in node.attrib.items() if k.split('}')[-1] == name), None)


def first(parent, name):
    return next((n for n in parent.iter() if tag(n) == name), None)


def relation(archive, part):
    rels = path.join(path.dirname(part), '_rels', path.basename(part) + '.rels')
    if rels not in archive.NameToInfo:
        return {}
    result = {}
    for r in xml(archive, rels):
        if r.get('TargetMode', '').lower() == 'external':
            continue
        target = unquote(r.get('Target', ''))
        name = path.normpath(path.join(path.dirname(part), target)).lstrip('/')
        if name in archive.NameToInfo and not name.startswith('../'):
            result[r.get('Id')] = name
    return result


def xml(archive, part):
    if archive.getinfo(part).file_size > 16 << 20:
        raise DocumentError('문서 내부의 XML 크기가 제한을 초과했습니다.')
    return ET.fromstring(archive.read(part))


def image_parts(archive, part, slide=False):
    root = xml(archive, part)
    rels = relation(archive, part)
    parents = {child: node for node in root.iter() for child in node}
    for index, node in enumerate((n for n in root.iter() if tag(n) == 'pic'), 1):
        ref = first(node, 'blip')
        target = ref is not None and rels.get(attr(ref, 'embed'))
        if not target or '/media/' not in target:
            continue
        info = archive.getinfo(target)
        if info.file_size > MAX_BYTES:
            raise DocumentError('문서에 40MB를 초과하는 사진이 있습니다.')
        im = decode(archive.read(target))
        if im.width < 70 or im.height < 70:
            continue
        src = first(node, 'srcRect')
        if src is not None:
            l, t, r, b = (max(0, int(src.get(c, '0'))) / 100000 for c in 'ltrb')
            if l + r < .97 and t + b < .97:
                im = im.crop((round(l * im.width), round(t * im.height),
                              round((1 - r) * im.width), round((1 - b) * im.height)))
        transform = first(node, 'xfrm')
        if transform is not None:
            angle = int(transform.get('rot', '0')) / 60000
            if angle % 360:
                im = im.rotate(-angle, expand=True, fillcolor='white')
        position = f'사진 {index}'
        if slide:
            offset = first(node, 'off')
            if offset is not None:
                x, y = (round(int(offset.get(k, 0)) / 36000) for k in 'xy')
                position += f' · 좌측 {x}mm 상단 {y}mm'
        else:
            anchor = first(parents[node], 'from')
            if anchor is not None:
                col, row = (int(first(anchor, k).text) + 1 for k in ('col', 'row'))
                letters = ''
                while col:
                    col, digit = divmod(col - 1, 26)
                    letters = chr(65 + digit) + letters
                position += f' · {letters}{row}'
        yield position, im


def office(content, ppt):
    with zipfile.ZipFile(BytesIO(content)) as archive:
        entries = archive.infolist()
        if len(entries) > 4000 or sum(i.file_size for i in entries) > 250 << 20:
            raise DocumentError('압축을 푼 문서가 너무 큽니다. 문서를 나눠 주세요.')
        main = 'ppt/presentation.xml' if ppt else 'xl/workbook.xml'
        refs = relation(archive, main)
        nodes = (n for n in xml(archive, main).iter() if tag(n) == ('sldId' if ppt else 'sheet'))
        for number, node in enumerate(nodes, 1):
            # p:sldId has both an unqualified id and r:id.
            ids = [v for k, v in node.attrib.items() if k.endswith('}id')]
            part = refs.get(ids[0]) if ids else None
            if not part:
                continue
            if ppt:
                for pos, im in image_parts(archive, part, True):
                    yield Picture(im, f'슬라이드 {number} · {pos}', True)
            else:
                sheet = node.get('name', '')[:31]
                links = relation(archive, part)
                for item in xml(archive, part).iter():
                    if tag(item) != 'drawing':
                        continue
                    drawing = links.get(attr(item, 'id'))
                    if drawing:
                        for pos, im in image_parts(archive, drawing):
                            yield Picture(im, f'시트 {sheet} · {pos}', True)


def pdf_pages(content):
    import pypdfium2 as pdf
    doc = pdf.PdfDocument(content)
    try:
        if len(doc) > 100:
            raise DocumentError('PDF 한 파일은 100쪽까지 읽을 수 있습니다.')
        for page_no in range(len(doc)):
            page = doc[page_no]
            bitmap = None
            try:
                width, height = page.get_size()
                scale = min(4.0, 2300 / max(width, height))
                bitmap = page.render(scale=scale)
                im = bitmap.to_pil().convert('RGB').copy()
                yield Picture(im, f'{page_no + 1}쪽', True)
            finally:
                if bitmap is not None:
                    bitmap.close()
                page.close()
    finally:
        doc.close()


def pictures(content, fmt):
    if len(content) > MAX_BYTES or not content:
        raise DocumentError('원본 한 파일의 크기는 1바이트부터 40MB까지입니다.')
    if fmt in ('pptx', 'xlsx'):
        stream = office(content, fmt == 'pptx')
    elif fmt == 'pdf':
        stream = pdf_pages(content)
    elif fmt in ('jpg', 'jpeg', 'png', 'webp'):
        stream = (Picture(decode(content), '사진 1', True),)
    else:
        raise DocumentError('PDF, PPTX, XLSX, JPG, PNG, WebP를 선택하세요.')
    count = 0
    for count, frame in enumerate(stream, 1):
        if count > MAX_ITEMS:
            raise DocumentError('한 파일에서 읽을 수 있는 원본 수를 초과했습니다.')
        yield frame
    if not count:
        raise DocumentError('포함된 사진을 찾지 못했습니다. 문서에 사진이 삽입돼 있는지 확인하세요.')
