"""Data-only artifact codec. Reads JSON on stdin, emits verified bytes on stdout.
No paths, expressions, templates or commands are accepted from the planner.
"""
import base64
import csv
import importlib
import io
import json
import math
import os
from pathlib import Path
import re
import sys
import textwrap
import zipfile
from xml.etree import ElementTree as ET

INK, ACCENT, PAPER = "152D36", "00695F", "F0F6F4"
IMAGE = {"png":"PNG", "jpg":"JPEG", "jpeg":"JPEG", "webp":"WEBP"}
DEPS = {"xlsx":["openpyxl"], "docx":["docx"], "pptx":["pptx"],
        "pdf":["reportlab", "pypdf"], **{f:["PIL.Image"] for f in IMAGE}}


def check(condition):
    if not condition:
        raise ValueError("Invalid or unverifiable output")


def string(s, limit):
    check(isinstance(s, str) and 0 < len(s) <= limit and s.strip()
          and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", s))
    return s


def font_files(chars=""):
    from reportlab.pdfbase.ttfonts import TTFont
    for path, bold in [
        ("/System/Library/Fonts/Supplemental/Arial.ttf", "Arial Bold.ttf"),
        ("/System/Library/Fonts/Supplemental/STIXTwoText.ttf", "STIXTwoText.ttf"),
        (os.environ.get("WINDIR", "C:/Windows") + "/Fonts/arial.ttf", "arialbd.ttf"),
        ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "DejaVuSans-Bold.ttf"),
        ("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf")]:
        p = Path(path)
        if p.is_absolute() and p.is_file() and p.with_name(bold).is_file():
            pair = str(p), str(p.with_name(bold))
            if not chars or all({ord(c) for c in chars if not c.isspace()} <= TTFont("Check", f).face.charWidths.keys() for f in pair):
                return pair
    raise RuntimeError("Cyrillic font unavailable")


def sections(data):
    title = string(data["title"], 110)
    parts = [(string(p["heading"], 110), string(p["body"], 8000)) for p in data["sections"]]
    check(1 <= len(parts) <= 64)
    return title, parts


def table(data):
    rows = data["rows"]
    check(isinstance(rows, list) and 1 <= len(rows) <= 5000 and 1 <= len(rows[0]) <= 128)
    for row in rows:
        check(isinstance(row, list) and len(row) == len(rows[0]))
        for cell in row:
            if isinstance(cell, str):
                check(len(cell) <= 8192 and not re.match(r"^\s*[=+@-]", cell))
            else:
                check(type(cell) in (float, int, bool) and math.isfinite(cell) and abs(cell) < 10**15)
    check(all(string(h, 255) for h in rows[0]))
    return rows


def workbook(data, out):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    rows = table(data)
    book = Workbook()
    sheet = book.active
    sheet.title = data.get("sheet", "Данные")
    sheet.freeze_panes = "A2"
    sheet.sheet_view.showGridLines = False
    for i, row in enumerate(rows, 1):
        sheet.append(row)
        sheet.row_dimensions[i].height = 30 if i == 1 else 24
        for c in sheet[i]:
            c.font = Font(name="Calibri", bold=i == 1, color="FFFFFF" if i == 1 else INK)
            c.fill = PatternFill("solid", fgColor=ACCENT if i == 1 else PAPER if i % 2 == 0 else "FFFFFF")
            c.alignment = Alignment(vertical="center", indent=1, wrap_text=True)
    for n, col in enumerate(zip(*rows), 1):
        sheet.column_dimensions[get_column_letter(n)].width = min(66, max(14, max(len(str(x)) for x in col) + 6))
    sheet.auto_filter.ref = sheet.dimensions
    book.save(out)
    reopened = load_workbook(io.BytesIO(out.getvalue()), read_only=True)
    check(list(reopened.active.values) == [tuple(None if v == "" else v for v in row) for row in rows])
    reopened.close()
    return "строк " + str(len(rows))


def document(data, out):
    from docx import Document
    from docx.shared import Pt, RGBColor, Cm
    title, parts = sections(data)
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    for key, size, color in [("Normal", 12, INK), ("Title", 28, INK), ("Heading 1", 16, ACCENT)]:
        font = doc.styles[key].font
        font.name, font.size, font.color.rgb = "Arial", Pt(size), RGBColor.from_string(color)
    doc.add_heading(title, 0)
    for heading, body in parts:
        doc.add_heading(heading, 1)
        doc.add_paragraph(body)
    doc.save(out)
    paragraphs = Document(io.BytesIO(out.getvalue())).paragraphs
    check([p.text for p in paragraphs] == [title] + [v for pair in parts for v in pair])
    return "разделов " + str(len(parts))


def presentation(data, out):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.dml.color import RGBColor
    title, parts = sections(data)
    # Measure with a real font when available. Reserve text-frame padding
    # and leading. Missing optional fonts keep the portable length guard.
    def fitted(text, width, height, size, bold):
        try:
            from PIL import ImageFont
        except ImportError:
            return size
        family = "Arial Bold" if bold else "Arial"
        fonts = ["/System/Library/Fonts/Supplemental/" + family + ".ttf",
                 "arialbd.ttf" if bold else "arial.ttf",
                 "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"]
        for name in fonts:
            try:
                for pt in range(size, min(size, 15) - 1, -1):
                    font = ImageFont.truetype(name, pt * 2)
                    limit = (width - .25) * 144
                    lines = 0
                    longest = 0
                    for segment in text.splitlines():
                        lines += 1
                        line = ""
                        for word in segment.split():
                            trial = (line + " " + word).strip()
                            if line and font.getlength(trial) > limit:
                                lines += 1
                                line = word
                            else:
                                line = trial
                            longest = max(longest, font.getlength(line))
                    if longest <= limit and lines * pt * 1.26 <= (height - .1) * 72:
                        return pt
                check(False)
            except (OSError, AttributeError):
                continue
        return size

    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
    for i, (heading, body) in enumerate(parts):
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = RGBColor.from_string(INK if not i else PAPER)
        def label(x, y, w, h, text, size, color, bold=False):
            size = fitted(text, w, h, size, bold)
            box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
            box.text_frame.word_wrap = True
            box.text_frame.auto_size = None
            box.text = text
            for para in box.text_frame.paragraphs:
                para.font.name, para.font.size, para.font.bold = "Arial", Pt(size), bold
                para.font.color.rgb = RGBColor.from_string(color)
        primary, secondary = ("FFFFFF", "8AE1CE") if not i else (INK, ACCENT)
        label(.74, .5, 10.1, .84, title, 15, secondary, True)
        label(11.25, .5, 1.8, .5, f"{i+1:02} / {len(parts):02}", 15, secondary)
        check(len(heading) <= 75 and sum(max(1, len(textwrap.wrap(line, 54))) for line in body.splitlines()) <= 7)
        label(.72, 1.48, 11.6, 1.65, heading, 36, primary, True)
        label(.74, 3.36, 11.45, 3.55, body, 21, primary)
    deck.save(out)
    saved = Presentation(io.BytesIO(out.getvalue()))
    check([[sh.text for sh in slide.shapes] for slide in saved.slides]
          == [[title, f"{i+1:02} / {len(parts):02}", *p] for i, p in enumerate(parts)])
    check(all(0 <= sh.left < sh.left + sh.width <= saved.slide_width and
              0 <= sh.top < sh.top + sh.height <= saved.slide_height
              for slide in saved.slides for sh in slide.shapes))
    return "слайдов " + str(len(parts))


def pdf(data, out):
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.colors import HexColor
    from xml.sax.saxutils import escape
    from pypdf import PdfReader
    title, parts = sections(data)
    glyphs = title + "".join(v for pair in parts for v in pair)
    for key, f in zip(["A", "B"], font_files(glyphs)):
        pdfmetrics.registerFont(TTFont(key, f))
    doc = SimpleDocTemplate(out, title=title, leftMargin=48, rightMargin=48, topMargin=60, bottomMargin=60)
    content = []
    def block(txt, size, color, font):
        style = ParagraphStyle(font, fontName=font, fontSize=size, leading=size*1.35,
                               textColor=HexColor("#"+color), keepWithNext=font=="B")
        content.extend([Paragraph(escape(txt).replace("\n", "<br/>"), style), Spacer(1, 13)])
    block(title, 26, INK, "B")
    for heading, body in parts:
        block(heading, 15, ACCENT, "B")
        block(body, 11.5, INK, "A")
    doc.build(content)
    reader = PdfReader(io.BytesIO(out.getvalue()), strict=True)
    actual = "".join("".join(p.extract_text().split()) for p in reader.pages)
    check(actual == "".join(glyphs.split()))
    return str(len(reader.pages)) + " стр."


def vector(txt):
    check("<!" not in txt and "<?" not in txt and not re.search(r"url\s*\(|\\|@import", txt, re.I))
    root = ET.fromstring(txt)
    ns = "{http://www.w3.org/2000/svg}"
    check(root.tag == ns+"svg" and re.fullmatch(r"0 0 [1-9]\d{0,3} [1-9]\d{0,3}", root.get("viewBox", "")))
    shapes = "rect path circle ellipse line polyline polygon text".split()
    attrs = set("viewBox width height x y x1 y1 x2 y2 rx ry r cx cy d points stroke stroke-width stroke-linecap stroke-linejoin fill fill-rule opacity transform font-family font-weight font-size text-anchor".split())
    count = 0
    for el in root.iter():
        check(el.tag in {ns+t for t in shapes+["svg","g","title","desc"]} and set(el.attrib) <= attrs)
        for key in ["fill","stroke"]:
            check(re.fullmatch(r"#[a-fA-F0-9]{3,8}|[a-zA-Z]+", el.get(key,"none")))
        if el.tag[len(ns):] in shapes:
            count += 1
    check(count > 0)
    return "элементов "+str(count)


def image(data, out, fmt):
    from PIL import Image
    raw = base64.b64decode(data["image"], validate=True)
    with Image.open(io.BytesIO(raw), formats=["PNG"]) as img:
        w, h = img.size
        check(min(w,h) >= 128 and w*h <= 20000000)
        img.load()
        check(any(a < b for a,b in img.convert("RGB").getextrema()))
        if fmt == "png":
            out.write(raw)
        else:
            img.convert("RGB").save(out, IMAGE[fmt], quality=94)
    with Image.open(io.BytesIO(out.getvalue()), formats=[IMAGE[fmt]]) as result:
        result.load()
        check(result.size == (w,h))
        result.thumbnail((540,540))
        preview = io.BytesIO()
        result.convert("RGB").save(preview, "JPEG", quality=78)
    return f"{w}×{h}", base64.b64encode(preview.getvalue()).decode("ascii")


def render(fmt, data):
    out = io.BytesIO()
    if fmt in IMAGE:
        detail, preview = image(data, out, fmt)
    elif fmt in ["docx","pptx","pdf","xlsx"]:
        detail = {"docx":document, "pptx":presentation, "pdf":pdf, "xlsx":workbook}[fmt](data, out)
        if fmt != "pdf":
            with zipfile.ZipFile(out) as z:
                check(z.testzip() is None)
    elif fmt == "csv":
        rows = table(data)
        buf = io.StringIO(newline="")
        csv.writer(buf).writerows(rows)
        check(list(csv.reader(io.StringIO(buf.getvalue()))) == [[str(x) for x in row] for row in rows])
        out.write(buf.getvalue().encode("utf-8-sig"))
        detail = "строк "+str(len(rows))
    elif fmt == "json":
        text = json.dumps(data["value"], ensure_ascii=False, indent=2, allow_nan=False)
        check(json.loads(text) == data["value"] and data["value"] not in [None, "", [], {}])
        out.write((text+"\n").encode())
        detail = "JSON"
    else:
        check(fmt in ["txt","md","svg"])
        text = string(data["text"], 262144)
        detail = vector(text) if fmt == "svg" else "знаков "+str(len(text))
        out.write(text.encode())
    check(0 < len(out.getvalue()) <= 16000000)
    return {"bytes":base64.b64encode(out.getvalue()).decode("ascii"), "detail":detail, "preview":preview if fmt in IMAGE else None}


if __name__ == "__main__":
    payload = json.load(sys.stdin.buffer)
    if "check" in payload:
        for ext in payload["check"]:
            for module in DEPS.get(ext, []):
                importlib.import_module(module)
            if ext == "pdf":
                font_files()
        print("{}")
    else:
        print(json.dumps(render(payload["format"], payload["data"])))
