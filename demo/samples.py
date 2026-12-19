"""Synthetic receipt fixtures. All artwork and values are generated locally."""
import base64
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from PIL import Image, ImageDraw, ImageFont


def receipt(item):
    fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    regular = ImageFont.truetype(str(fonts / "malgun.ttf"), 36)
    bold = ImageFont.truetype(str(fonts / "malgunbd.ttf"), 40)
    tag = ImageFont.truetype(str(fonts / "malgunbd.ttf"), 28)
    image = Image.new("RGB", (720, 860), "white")
    draw = ImageDraw.Draw(image)
    ink, green = "#172637", "#007766"
    draw.rectangle((0, 0, 719, 11), fill=green)
    draw.text((48, 88), item["merchantName"], font=bold, anchor="ls", fill=ink)
    draw.rounded_rectangle((464, 40, 668, 101), radius=15, fill="#E3F6F0")
    draw.text((566, 70), "합성 영수증", font=tag, anchor="mm", fill=green)
    rows = [("사업자번호", "businessNo"), ("거래일자", "paidOn"), ("승인번호", "approvalNo"),
            ("과세물품가액", "taxableSupply"), ("면세금액", "exempt"), ("부가세", "vat"), ("합계", "total")]
    for i, (label, field) in enumerate(rows):
        y = 190 + 90 * i
        if i == 6:
            draw.rectangle((0, y-64, 719, y+33), fill="#E3F6F0")
        value = item[field]
        if isinstance(value, int):
            value = f"{value:,}원"
        draw.text((48, y), label, font=regular, anchor="ls", fill=ink)
        draw.text((665, y), value, font=regular, anchor="rs", fill=ink)
    for y in (126, 401):
        draw.line((48, y, 665, y), fill="#BACBD7", width=2)
    draw.text((360, 809), "시연 전용  ·  실제 결제 내역이 아닙니다", font=tag, anchor="mm", fill="#576D7F")
    return image


# Minimal Office packages. Use internal relationships only and fixed ZIP timestamps.
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
X = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
CT = "application/vnd.openxmlformats-officedocument."
PNG = '<Default Extension="png" ContentType="image/png"/>'


def relationships(*items):
    rows = "".join(f'<Relationship Id="rId{i}" Type="{R}/{kind}" Target="{target}"/>'
                   for i, (kind, target) in enumerate(items, 1))
    return f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rows}</Relationships>'


def package(file, parts):
    with ZipFile(file, "w") as archive:
        for name, blob in parts.items():
            archive.writestr(ZipInfo(name), blob, compress_type=ZIP_DEFLATED)


def picture(ns, number, rel, width, height, offset=0):
    lock = '<a:picLocks noChangeAspect="1"/>'
    extra = '<p:nvPr/>' if ns == "p" else ""
    return (f'<{ns}:pic><{ns}:nvPicPr><{ns}:cNvPr id="{number}" name="합성 영수증 {number}"/>'
            f'<{ns}:cNvPicPr>{lock}</{ns}:cNvPicPr>{extra}</{ns}:nvPicPr>'
            f'<{ns}:blipFill><a:blip r:embed="rId{rel}"/><a:stretch><a:fillRect/></a:stretch></{ns}:blipFill>'
            f'<{ns}:spPr><a:xfrm><a:off x="{offset}" y="0"/><a:ext cx="{width}" cy="{height}"/></a:xfrm>'
            f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></{ns}:spPr></{ns}:pic>')


def spreadsheet(file, template, photos):
    # Retain the service's workbook and styles, adding a pair of embedded PNGs.
    with ZipFile(BytesIO(template)) as archive:
        parts = {name: archive.read(name).decode() for name in archive.namelist()}
    drawing = '<Override PartName="/xl/drawings/drawing1.xml" ContentType="' + CT + 'drawing+xml"/>'
    types = parts["[Content_Types].xml"]
    parts["[Content_Types].xml"] = types.replace("</Types>", PNG + drawing + "</Types>")
    sheet = "xl/worksheets/sheet1.xml"
    parts[sheet] = parts[sheet].replace("</worksheet>", f'<drawing xmlns:r="{R}" r:id="rId1"/></worksheet>')
    parts["xl/worksheets/_rels/sheet1.xml.rels"] = relationships(("drawing", "../drawings/drawing1.xml"))
    width, height = 360 * 9525, 430 * 9525
    anchors, links = [], []
    for n, image in enumerate(photos, 1):
        col = 0 if n == 1 else 6
        anchors.append(
            f'<xdr:oneCellAnchor><xdr:from><xdr:col>{col}</xdr:col><xdr:colOff>0</xdr:colOff>'
            f'<xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="{width}" cy="{height}"/>'
            + picture("xdr", n, n, width, height) + '<xdr:clientData/></xdr:oneCellAnchor>')
        parts[f"xl/media/photo{n}.png"] = image
        links.append(("image", f"../media/photo{n}.png"))
    parts["xl/drawings/drawing1.xml"] = f'<xdr:wsDr xmlns:xdr="{X}" xmlns:a="{A}" xmlns:r="{R}">' + "".join(anchors) + '</xdr:wsDr>'
    parts["xl/drawings/_rels/drawing1.xml.rels"] = relationships(*links)
    package(file, parts)


def theme():
    slots = "dk1 lt1 dk2 lt2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink".split()
    colors = "172637 FFFFFF 576D7F E3F6F0 007766 276498 834CB7 05827D DF8410 657E24 245CAA 72438A".split()
    palette = "".join(f'<a:{k}><a:srgbClr val="{c}"/></a:{k}>' for k, c in zip(slots, colors, strict=True))
    font = '<a:latin typeface="Arial"/><a:ea typeface="Malgun Gothic"/><a:cs typeface="Arial"/>'
    fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
    stroke = f'<a:ln w="12700">{fill}<a:prstDash val="solid"/></a:ln>'
    effect = '<a:effectStyle><a:effectLst/></a:effectStyle>'
    return (f'<a:theme xmlns:a="{A}" name="합성 증빙"><a:themeElements>'
            f'<a:clrScheme name="기본">{palette}</a:clrScheme><a:fontScheme name="기본">'
            f'<a:majorFont>{font}</a:majorFont><a:minorFont>{font}</a:minorFont></a:fontScheme>'
            f'<a:fmtScheme name="기본"><a:fillStyleLst>{fill * 3}</a:fillStyleLst>'
            f'<a:lnStyleLst>{stroke * 3}</a:lnStyleLst><a:effectStyleLst>{effect * 3}</a:effectStyleLst>'
            f'<a:bgFillStyleLst>{fill * 3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>')


def presentation(file, photos):
    ns = f'xmlns:p="{P}" xmlns:r="{R}" xmlns:a="{A}"'
    w, h = 720 * 9525, 860 * 9525
    frame = ('<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/>'
             '<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>')
    end = '</p:spTree></p:cSld>'
    layout, master = "slideLayouts/slideLayout1.xml", "slideMasters/slideMaster1.xml"
    links = [("slideMaster", master)]
    types = {"presentation.xml": "presentationml.presentation.main", master: "presentationml.slideMaster",
             layout: "presentationml.slideLayout", "theme/theme1.xml": "theme"}
    parts = {
        "_rels/.rels": relationships(("officeDocument", "ppt/presentation.xml")),
        "ppt/theme/theme1.xml": theme(),
        "ppt/" + master: (f'<p:sldMaster {ns}>{frame}{end}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" '
                          + "".join(f'accent{n}="accent{n}" ' for n in range(1, 7))
                          + 'hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>'
                            '<p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'),
        "ppt/slideMasters/_rels/slideMaster1.xml.rels": relationships(
            ("slideLayout", "../" + layout), ("theme", "../theme/theme1.xml")),
        "ppt/" + layout: f'<p:sldLayout {ns} type="blank" preserve="1">{frame}{end}</p:sldLayout>',
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relationships(("slideMaster", "../" + master)),
    }
    ids = []
    for n, image in enumerate(photos, 1):
        slide = f"slides/slide{n}.xml"
        ids.append(f'<p:sldId id="{255+n}" r:id="rId{1+n}"/>')
        links.append(("slide", slide))
        types[slide] = "presentationml.slide"
        parts["ppt/" + slide] = f'<p:sld {ns}>{frame}{picture("p", 2, 2, w, h)}{end}</p:sld>'
        parts[f"ppt/media/photo{n}.png"] = image
        parts[f"ppt/slides/_rels/slide{n}.xml.rels"] = relationships(
            ("slideLayout", "../" + layout), ("image", f"../media/photo{n}.png"))
    parts["ppt/presentation.xml"] = (f'<p:presentation {ns}><p:sldMasterIdLst>'
                                     '<p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
                                     f'<p:sldIdLst>{"".join(ids)}</p:sldIdLst>'
                                     f'<p:sldSz cx="{w}" cy="{h}"/><p:notesSz cx="{w}" cy="{h}"/></p:presentation>')
    parts["ppt/_rels/presentation.xml.rels"] = relationships(*links)
    parts["[Content_Types].xml"] = (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>' + PNG
        + "".join(f'<Override PartName="/ppt/{name}" ContentType="{CT}{kind}+xml"/>' for name, kind in types.items())
        + '</Types>')
    package(file, parts)


def pdf(file, images):
    # Pillow's PDF writer re-encodes RGB as JPEG. Keep the exact PNG pixels
    # with FlateDecode and a 4:1 pixel/point ratio matching vision.documents.
    import zlib
    width, height = images[0].size
    w, h = width // 4, height // 4
    kids = " ".join(f"{3 + i * 3} 0 R" for i in range(len(images)))
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               f"<< /Type /Pages /Count {len(images)} /Kids [{kids}] >>".encode()]
    for im in images:
        n = len(objects) + 1
        objects.append((f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources "
                        f"<< /XObject << /Pic {n+1} 0 R >> >> /Contents {n+2} 0 R >>").encode())
        raw = zlib.compress(im.tobytes())
        objects.append((f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB "
                        f"/BitsPerComponent 8 /Filter /FlateDecode /Length {len(raw)} >>\nstream\n").encode()
                       + raw + b"\nendstream")
        ops = f"q {w} 0 0 {h} 0 0 cm /Pic Do Q".encode()
        objects.append(f"<< /Length {len(ops)} >>\nstream\n".encode() + ops + b"\nendstream")
    content = BytesIO()
    content.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    table = ["0000000000 65535 f \n"]
    for n, body in enumerate(objects, 1):
        table.append(f"{content.tell():010d} 00000 n \n")
        content.write(f"{n} 0 obj\n".encode() + body + b"\nendobj\n")
    start = content.tell()
    content.write(f"xref\n0 {len(table)}\n{''.join(table)}".encode())
    content.write(f"trailer\n<< /Root 1 0 R /Size {len(table)} >>\nstartxref\n{start}\n%%EOF\n".encode())
    file.write_bytes(content.getvalue())


def main():
    data = json.load(sys.stdin)
    out = Path(sys.argv[1])
    images = [receipt(r) for r in data["cases"]]
    for name, im in zip(data["png"], images, strict=True):
        im.save(out / name)
    photos = [(out / name).read_bytes() for name in data["png"]]
    bundle = out / data["bundle"]
    presentation(bundle.with_suffix(".pptx"), photos)
    spreadsheet(bundle.with_suffix(".xlsx"), base64.b64decode(data["sheets"]), photos)
    pdf(bundle.with_suffix(".pdf"), images)


if __name__ == "__main__":
    main()
