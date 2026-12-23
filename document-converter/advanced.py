"""One isolated job per invocation. All file names are fixed by the host."""
import io
import json
import logging
import math
import re
import sys
from importlib.metadata import version
from pathlib import Path

import pdfplumber
import pypdfium2 as pdfium
from docx import Document
from docx.enum.section import WD_ORIENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

logging.disable(logging.CRITICAL)


def require(condition):
    if not condition:
        raise ValueError("Invalid or oversized document")


def pages(spec, count):
    require(0 < count <= 300)
    result = []
    for part in re.split("[,，]", spec.strip() or f"1-{count}"):
        match = re.fullmatch(r"(\d+)(?:\s*-\s*(\d+))?", part.strip())
        require(match)
        start, end = int(match[1]), int(match[2] or match[1])
        require(1 <= start <= end <= count and len(result) + end - start < 100)
        result.extend(range(start, end + 1))
    return result


def clean(text):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", text or "")


def box(obj):
    return tuple(obj[key] for key in ("x0", "top", "x1", "bottom"))


def inside(bounds, obj):
    x, y, right, bottom = box(obj)
    return (bounds[0] <= (x + right) / 2 <= bounds[2]
            and bounds[1] <= (y + bottom) / 2 <= bounds[3])


def grid(table):
    # pdfplumber reports one rectangle per real cell, including spans.
    xs = sorted({x for cell in table.cells for x in cell[::2]})
    ys = sorted({y for cell in table.cells for y in cell[1::2]})
    require(len(xs) <= 64 and len(ys) <= 501 and len(xs)*len(ys) <= 6000)
    values = table.extract()
    fills = [r for r in table.page.rects if r["fill"] and r["non_stroking_color"]]
    cells = []
    for row, values_row in zip(table.rows, values):
        for bounds, text in zip(row.cells, values_row):
            if bounds is None:
                continue
            x, y, right, bottom = bounds
            color = None
            for rect in reversed(fills):
                if (rect["x0"] <= (x+right)/2 <= rect["x1"]
                        and rect["top"] <= (y+bottom)/2 <= rect["bottom"]):
                    rgb = rect["non_stroking_color"]
                    if isinstance(rgb, (list, tuple)) and len(rgb) == 3:
                        color = "".join(f"{round(max(0,min(1,c))*255):02X}" for c in rgb)
                    break
            cells.append((ys.index(y), xs.index(x), ys.index(bottom), xs.index(right),
                          clean(text), color))
    return xs, ys, cells


def word_table(doc, table, width, pictures):
    xs, ys, cells = grid(table)
    target = doc.add_table(rows=len(ys)-1, cols=len(xs)-1)
    target.style = "Table Grid"
    target.autofit = False
    scale = min(1, width / (xs[-1]-xs[0]))
    for i, row in enumerate(target.rows):
        row.height = Pt(min(150, (ys[i+1]-ys[i])*0.9))
    # Cache the unmerged grid. Rebuilding the table's entire cell list for
    # each lookup is quadratic for long statements.
    slots = [row.cells for row in target.rows]
    for i, col in enumerate(target.columns):
        col.width = Pt(scale * (xs[i+1]-xs[i]))
        for row in slots:
            row[i].width = col.width
    for r, c, end, right, text, fill in cells:
        cell = slots[r][c]
        if end > r+1 or right > c+1:
            cell = cell.merge(slots[end-1][right-1])
        para = cell.paragraphs[0]
        run = para.add_run(text)
        run.bold = r == 0
        if fill:
            bg = OxmlElement("w:shd")
            bg.set(qn("w:fill"), fill)
            cell._tc.get_or_add_tcPr().append(bg)
            if sum(bytes.fromhex(fill)) < 340:
                run.font.color.rgb = RGBColor(255, 255, 255)
        for bounds, image in pictures:
            if inside((xs[c], ys[r], xs[right], ys[end]), bounds):
                image(para, max(5, scale*(xs[right]-xs[c])-12))


def excel_table(sheet, table, offset):
    xs, ys, cells = grid(table)
    side = Side(style="thin", color="75879A")
    for i in range(1, len(xs)):
        col = sheet.column_dimensions[get_column_letter(i)]
        col.width = max(col.width, min(70, (xs[i]-xs[i-1])/5))
    for r, c, end, right, text, fill in cells:
        row = offset+r
        if end > r+1 or right > c+1:
            sheet.merge_cells(start_row=row, start_column=c+1,
                              end_row=offset+end-1, end_column=right)
        cell = sheet.cell(row, c+1, text)
        cell.data_type = "s"  # PDF text is never an Excel formula.
        cell.border = Border(left=side, right=side, top=side, bottom=side)
        cell.alignment = Alignment(wrap_text=True, vertical="center")
        cell.font = Font(bold=r == 0, color="FFFFFF" if fill and sum(bytes.fromhex(fill)) < 340 else "222222")
        if fill:
            cell.fill = PatternFill("solid", fgColor=fill)
    return offset + len(ys)


def split_line(line):
    parts = [[]]
    for char in line["chars"]:
        if parts[-1] and char["x0"] - parts[-1][-1]["x1"] > max(16, char["size"]*1.6):
            parts.append([])
        parts[-1].append(char)
    return parts


def paragraphs(page, tables):
    filtered = page.filter(lambda o: o["object_type"] == "char"
                          and not any(inside(t.bbox, o) for t in tables))
    # Accommodate the different baselines used by adjacent CJK and Latin fonts.
    for line in filtered.extract_text_lines(y_tolerance=6):
        parts = split_line(line)
        # Split at the same visual gaps used for column reconstruction.
        text = clean(line["text"])
        if len(parts) > 1:
            text = "\t".join(pdfplumber.utils.extract_text(p).strip() for p in parts)
        yield line, clean(text)


def vector_regions(page, tables, lines):
    """Keep standalone vector artwork without copying text or grid rules twice."""
    excluded = [t.bbox for t in tables] + [box(i) for i in page.images]
    labels = [box(line) for line, _ in lines]

    def touches(a, b, gap=0):
        return (a[0] <= b[2]+gap and a[2] >= b[0]-gap
                and a[1] <= b[3]+gap and a[3] >= b[1]-gap)

    groups = []
    for obj in page.rects + page.lines + page.curves:
        x, y, right, bottom = box(obj)
        if right-x < 3 and bottom-y < 3:
            continue
        area = (max(0, x-1), max(0, y-1), min(page.width, right+1), min(page.height, bottom+1))
        if any(touches(area, other, 1) for other in excluded):
            continue
        if area[2] <= area[0] or area[3] <= area[1]:
            continue
        for group in groups.copy():
            if touches(area, group, 5):
                groups.remove(group)
                area = (min(area[0], group[0]), min(area[1], group[1]),
                        max(area[2], group[2]), max(area[3], group[3]))
        groups.append(area)
        if len(groups) > 100:
            return
    for area in groups:
        if not any(touches(area, label) for label in labels):
            yield area


def write_word(doc, page, raster, tables, lines, stats):
    section = doc.add_section() if stats["pages"] else doc.sections[0]
    w, h = page.width, page.height
    section.orientation = WD_ORIENT.LANDSCAPE if w > h else WD_ORIENT.PORTRAIT
    scale = min(1, 1584/max(w, h))
    section.page_width, section.page_height = Pt(w*scale), Pt(h*scale)
    margin = min(24, w*scale/20, h*scale/20)
    section.top_margin = section.bottom_margin = Pt(margin)
    section.left_margin = section.right_margin = Pt(margin)
    width = w*scale - margin*2
    rendered = None

    def add_line(para, line, text, origin):
        first = line["chars"][0]
        for part in split_line(line)[1:]:
            para.paragraph_format.tab_stops.add_tab_stop(Pt(max(1, part[0]["x0"]*scale-origin)))
        run = para.add_run(text)
        run.font.size = Pt(max(6, min(32, first["size"]*scale)))
        run.bold = "bold" in first["fontname"].lower()
        run.font.name = "Arial"
        color = first["non_stroking_color"]
        if isinstance(color, (list, tuple)) and len(color) == 3 and sum(color) < 2.65:
            run.font.color.rgb = RGBColor(*(round(max(0,min(1,c))*255) for c in color))

    def picture(bounds):
        def insert(para, available):
            nonlocal rendered
            if rendered is None:
                rendered = raster.render(scale=min(2.5, math.sqrt(12e6/(w*h)))).to_pil().copy()
            x, y, right, bottom = bounds
            sx, sy = rendered.width/w, rendered.height/h
            region = rendered.crop((max(0, int(x*sx)), max(0, int(y*sy)),
                                    min(rendered.width, math.ceil(right*sx)),
                                    min(rendered.height, math.ceil(bottom*sy))))
            data = io.BytesIO()
            region.save(data, format="PNG")
            stats["bytes"] += data.tell()
            require(stats["bytes"] <= 24*1024**2)
            height = h*scale-2*margin-18
            if lines and (right-x)*(bottom-y) > w*h*0.75:
                height *= 0.72
            size = min(available, (right-x)*scale, height*region.width/region.height)
            para.add_run().add_picture(data, width=Pt(size))
            stats["pictures"] += 1
        return insert

    if not lines and not tables:
        picture((0, 0, w, h))(doc.add_paragraph(), width)
        stats["scans"].append(stats["pages"]+1)
        return
    events = [(t.bbox[1], t.bbox[0], "table", t) for t in tables]
    for bounds in vector_regions(page, tables, lines):
        events.append((bounds[1], bounds[0], "image", picture(bounds)))
    pictures = []
    # Use a two-cell layout for figures beside prose so Word can reflow both.
    remaining = list(lines)
    for obj in page.images:
        x, y, right, bottom = box(obj)
        bounds = (max(0, x), max(0, y), min(w, right), min(h, bottom))
        if bounds[2]-bounds[0] < 1 or bounds[3]-bounds[1] < 1:
            continue
        if (right-x)*(bottom-y) > w*h*0.75:
            # Keep the full scan as a reference after the editable OCR layer.
            events.append((h, 0, "image", picture(bounds)))
        elif any(inside(t.bbox, obj) for t in tables):
            pictures.append((obj, picture(bounds)))
        else:
            adjacent = [(l, s) for l, s in remaining
                        if y-1 <= l["top"] < bottom-1 and (l["x1"] <= x or l["x0"] >= right)]
            left = x > w/2
            if scale == 1 and adjacent and all((l["x1"] <= x) == left for l, _ in adjacent):
                for item in adjacent:
                    remaining.remove(item)
                events.append((y, x, "pair", (picture(bounds), adjacent, left, right-x)))
            else:
                events.append((y, x, "image", picture(bounds)))
    for line, text in remaining:
        if re.search(r"[∫∑√∏∇∞≈≠≤≥∂]|[=±]\s*\S+[\^²³]", text) or any(
                re.search("Math|Symbol|CMEX|CMSY", ch["fontname"]) for ch in line["chars"]):
            x, y, right, bottom = box(line)
            events.append((y, x, "image", picture((x-2, y-3, right+2, bottom+3))))
            stats["math"] += 1
        else:
            events.append((line["top"], line["x0"], "line", (line, text)))

    previous = margin
    for top, x, kind, value in sorted(events, key=lambda e: e[:2]):
        gap = Pt(max(0, min(18, (top-previous)*scale)))
        previous = top + 12
        if kind == "table":
            word_table(doc, value, width, pictures)
            previous = value.bbox[3]
        elif kind == "pair":
            image, adjacent, left, size = value
            group = doc.add_table(rows=1, cols=2)
            group.autofit = False
            for col, span in enumerate([width-size-12, size+12] if left else [size+12, width-size-12]):
                group.columns[col].width = group.cell(0, col).width = Pt(max(10, span))
            image(group.cell(0, int(left)).paragraphs[0], size)
            cell = group.cell(0, int(not left))
            for i, (line, text) in enumerate(adjacent):
                para = cell.add_paragraph() if i else cell.paragraphs[0]
                para.paragraph_format.space_after = Pt(3)
                add_line(para, line, text, line["x0"])
            previous = adjacent[-1][0]["bottom"]
        elif kind == "image":
            value(doc.add_paragraph(), width)
        else:
            line, text = value
            para = doc.add_paragraph()
            para.paragraph_format.space_before = gap
            if x > w*0.8:
                para.alignment = 2
            else:
                para.paragraph_format.left_indent = Pt(max(0, x*scale-margin))
            add_line(para, line, text, margin)
            previous = line["bottom"]


def convert(fmt, spec):
    stats = dict(pages=0, pictures=0, tables=0, math=0, bytes=0, scans=[])
    word = fmt == "docx"
    require(word or fmt == "xlsx")
    if word:
        doc = Document()
        normal = doc.styles["Normal"]
        normal.font.size = Pt(10)
        normal.paragraph_format.space_after = Pt(0)
        normal.paragraph_format.line_spacing = 1
    else:
        doc = Workbook()
        doc.remove(doc.active)
    with pdfplumber.open("input.pdf") as pdf, pdfium.PdfDocument("input.pdf") as raster:
        require(0 < len(raster) <= 300 and len(pdf.pages) == len(raster))
        for number in pages(spec, len(raster)):
            page = pdf.pages[number-1]
            require(72 <= min(page.width, page.height) and max(page.width, page.height) <= 10000
                    and max(page.width, page.height) / min(page.width, page.height) <= 12)
            require(len(page.chars) <= 30000 and len(page.images) <= 150 and len(page.edges) <= 5000)
            # Avoid expensive line intersections on dense technical drawings.
            candidates = page.find_tables() if len(page.edges) <= 1500 else []
            tables = [t for t in candidates if len(t.rows) >= 2 and len(t.columns) >= 2]
            require(len(tables) <= 50)
            stats["tables"] += len(tables)
            lines = list(paragraphs(page, tables))
            if word:
                pdf_page = raster[number-1]
                write_word(doc, page, pdf_page, tables, lines, stats)
                pdf_page.close()
            else:
                sheet = doc.create_sheet(f"Page {number}")
                if not tables and not lines:
                    stats["scans"].append(stats["pages"]+1)
                events = [(t.bbox[1], t) for t in tables] + [(l["top"], s) for l, s in lines]
                row = 1
                for _, value in sorted(events, key=lambda e: e[0]):
                    if isinstance(value, str):
                        for col, field in enumerate(value.split("\t"), 1):
                            sheet.cell(row, col, field).data_type = "s"
                        row += 1
                    else:
                        row = excel_table(sheet, value, row)
            page.close()
            stats["pages"] += 1
    require(word or len(stats["scans"]) != stats["pages"])
    doc.save("result." + fmt)
    return stats


if __name__ == "__main__":
    for pin in Path("requirements.txt").read_text().splitlines():
        name, expected = pin.split("==")
        require(version(name) == expected)
    if sys.argv[1:] == ["probe"]:
        print("ready")
    else:
        print(json.dumps(convert(sys.argv[1], Path("range.txt").read_text(encoding="utf8"))))
