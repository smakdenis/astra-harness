"""Offline copy and readback for plain two-column ID/price workbooks."""
import hashlib
import io
import json
import os
import stat
import xml.etree.ElementTree as ET
import re
import sys
import warnings
import zipfile
from copy import copy
from pathlib import Path


def require(condition):
    if not condition:
        raise ValueError("Unsupported workbook or failed readback")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def xml_part(archive, name, limit):
    entries = [item for item in archive.infolist() if item.filename == name]
    require(len(entries) == 1)
    item = entries[0]
    require(item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
    require(not item.flag_bits & 1 and item.file_size <= limit and item.compress_size <= limit+100000)
    xml = archive.read(item).decode("utf-8-sig")
    require("<!DOCTYPE" not in xml and "<!ENTITY" not in xml and "\x00" not in xml)
    return ET.fromstring(xml)


def sheet_index(filename, device, inode, added=None):
    # Normal lookups read only the index. During result verification count
    # populated rows on the one new tab, never returning cell contents.
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    result = {}
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(filename, flags | getattr(os, "O_BINARY", 0)), "rb") as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_size <= 512 * 1024 * 1024)
        require(str(info.st_ino) == inode and str(info.st_dev) == device)
        # Bound the directory before ZipFile allocates its records. Reject ZIP64.
        source.seek(max(0, info.st_size - 65557))
        tail = source.read()
        end = tail.rfind(b"PK\x05\x06")
        require(end >= 0 and end + 22 <= len(tail))
        require(end < 20 or tail[end-20:end-16] != b"PK\x06\x07")
        require(int.from_bytes(tail[end+10:end+12], "little") <= 8192)
        require(int.from_bytes(tail[end+12:end+16], "little") <= 2_000_000)
        with zipfile.ZipFile(source) as archive:
            require(len(archive.infolist()) <= 8192)
            root = xml_part(archive, "xl/workbook.xml", 1_000_000)
            if added is not None:
                require(info.st_nlink == 1)
                rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                tabs = list(root.find(ns+"sheets"))
                require(1 <= int(added) <= len(tabs))
                ids = [node.get("{"+rel+"}id") for node in tabs]
                require(all(ids) and len(ids) == len(set(ids)))
                links = xml_part(archive, "xl/_rels/workbook.xml.rels", 1_000_000)
                targets = {}
                for node in links:
                    if node.get("Id") not in ids:
                        continue
                    require(node.get("Id") not in targets and node.get("TargetMode", "Internal") == "Internal")
                    require(node.get("Type") == rel+"/worksheet")
                    path = node.get("Target", "")
                    require(re.fullmatch(r"(?:/xl/)?worksheets/sheet\d+\.xml", path))
                    targets[node.get("Id")] = "xl/"+path.removeprefix("/xl/")
                require(len(set(targets.values())) == len(ids))
                require(all(archive.namelist().count(path) == 1 for path in targets.values()))
                tab = xml_part(archive, targets[ids[int(added)-1]], 16_000_000)
                require(tab.tag == ns+"worksheet" and len(tab.findall(ns+"sheetData")) == 1)
                # Validate the archive without loading large original worksheets.
                # Keep the size and time bounds even on a hostile compressed file.
                require(sum(item.file_size for item in archive.infolist()) <= 2 * 1024**3)
                require(len(set(archive.namelist())) == len(archive.infolist()))
                require(archive.testzip() is None)
                result["archiveChecked"] = True
                result["formulaCells"] = sum(1 for _ in tab.iter(ns+"f"))
                result["errorCells"] = sum(1 for cell in tab.iter(ns+"c") if cell.get("t") == "e")
                result["populatedRows"] = sum(
                    any(v.tag in (ns+"v", ns+"t", ns+"f") and (v.text or "").strip() for v in row.iter())
                    for row in tab.find(ns+"sheetData").findall(ns+"row"))
    require(root.tag == ns+"workbook" and len(root.findall(ns+"sheets")) == 1)
    sheets = []
    for node in root.find(ns+"sheets"):
        name, state = node.get("name", ""), node.get("state", "visible")
        require(node.tag == ns+"sheet" and 0 < len(name) <= 31 and state in ("visible", "hidden", "veryHidden"))
        sheets.append([len(sheets)+1, name, state])
    require(0 < len(sheets) <= 256 and len({s[1].casefold() for s in sheets}) == len(sheets))
    print(json.dumps({"total":len(sheets), "hidden":sum(s[2] != "visible" for s in sheets), "sheets":sheets, **result}))


def read_book(data):
    from openpyxl import load_workbook
    require(len(data) <= 16_000_000)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parts = archive.infolist()
        require(len(parts) <= 1024 and sum(p.file_size for p in parts) <= 64_000_000)
        require(all(re.fullmatch(
            r"(?:\[Content_Types\]\.xml|_rels/\.rels|docProps/(?:app|core)\.xml|"
            r"xl/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|theme/theme\d+\.xml|"
            r"_rels/workbook\.xml\.rels|worksheets/sheet\d+\.xml))", p.filename
        ) for p in parts))
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        return load_workbook(io.BytesIO(data), keep_links=True)


def cell_record(cell, styles):
    # IDs are local to the workbook. Compare the resolved style properties
    # across the two workbooks, resolving each distinct style once per book.
    key = tuple(cell._style) if cell._style is not None else ()
    if key not in styles:
        styles[key] = tuple(str(copy(getattr(cell, name))) for name in
                            ("font", "fill", "border", "alignment", "number_format", "protection"))
    style = styles[key]
    return (cell.value, cell.data_type, style)


def snapshot(sheet, styles):
    require(sheet.max_row * sheet.max_column <= 200_000)
    return (
        sheet.sheet_state,
        sorted((c.coordinate, cell_record(c, styles)) for c in sheet._cells.values()
               if c.value is not None or c.has_style),
        str(sheet.merged_cells),
        repr(sheet.auto_filter),
        tuple(repr(rule) for rule in sheet.conditional_formatting),
        str(sheet.data_validations),
        tuple((key, dict(value), str(value._style)) for key,value in sheet.row_dimensions.items()),
        tuple((key, dict(value), str(value._style)) for key,value in sheet.column_dimensions.items()),
        sheet.freeze_panes,
    )


def main(source, sheet_name, staged, mode="create"):
    source = Path(source)
    raw = source.read_bytes()
    book = read_book(raw)
    require(not book.defined_names and not book._external_links)
    require(sum(s.max_row*s.max_column for s in book) <= 200_000)
    sheet = book[sheet_name]
    require(not sheet.merged_cells.ranges and not sheet.tables and not sheet.auto_filter.ref
            and not sheet.conditional_formatting and not sheet.data_validations.dataValidation
            and not sheet.row_dimensions and not sheet.defined_names)
    require(sheet.max_column == 2 and sheet.max_row >= 3 and sheet["A1"].value == "ID")
    end = sheet.max_row
    require(sheet.cell(end, 1).value == "Итого"
            and sheet.cell(end, 2).value == f"=SUM(B2:B{end - 1})")
    original_styles = {}
    snapshots = {s.title: snapshot(s, original_styles) for s in book if s.title != sheet_name}
    # References can change their meaning when rows move. Support literal
    # secondary sheets only until reference-aware rewriting is available.
    require(all(c.data_type != "f" for s in book if s != sheet for c in s._cells.values()))
    kept = [1]
    seen = set()
    for row in range(2, end):
        identifier, price = sheet.cell(row, 1), sheet.cell(row, 2)
        require(type(identifier.value) in (str,int) and identifier.value != ""
                and identifier.data_type != "f" and type(price.value) in (int,float))
        if identifier.value not in seen:
            kept.append(row)
            seen.add(identifier.value)
    kept.append(end)
    expected = [[cell_record(sheet.cell(row, col), original_styles) for col in (1, 2)] for row in kept]
    formula = f"=SUM(B2:B{len(kept)-1})"
    expected[-1][1] = (formula, "f", expected[-1][1][2])
    # Each retained row moves at most once, always toward the top, so its
    # destination cannot overwrite a later source. Drop only the tail.
    for dest, row in enumerate(kept, 1):
        if row != dest:
            sheet.move_range(f"A{row}:B{row}", rows=dest-row)
    if end > len(kept):
        sheet.delete_rows(len(kept)+1, end-len(kept))
    sheet.cell(len(kept),2,formula)
    if mode == "create":
        with Path(staged).open("xb") as output:
            book.save(output)
    else:
        require(mode == "verify")
    # Verification never changes a candidate saved by a previous process.
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(staged, flags), "rb") as saved:
        meta = os.fstat(saved.fileno())
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_size <= 16_000_000)
        result = saved.read(16_000_001)
    verified = read_book(result)
    after = verified[sheet_name]
    require(verified.sheetnames == book.sheetnames and after.sheet_state == sheet.sheet_state)
    saved_styles = {}
    require(after.max_row == len(expected) and after.max_column == 2)
    require(all([cell_record(c, saved_styles) for c in row] == expected[i]
                for i, row in enumerate(after.iter_rows())))
    require(all(snapshot(verified[name], saved_styles) == value for name,value in snapshots.items()))
    require(source.read_bytes() == raw)
    print(json.dumps({"sourceHash":digest(raw), "resultHash":digest(result),
                      "before":end-2, "after":len(kept)-2, "formula":formula,
                      "total":sum(row[1][0] for row in expected[1:-1]),
                      "originalUnchanged":True, "firstRowsAndOrderVerified":True,
                      "valuesAndStylesVerified":True, "otherSheetsAndVisibilityVerified":True}))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        import openpyxl
        print("true")
    elif sys.argv[1] == "--sheets":
        sheet_index(*sys.argv[2:])
    else:
        main(*sys.argv[1:])
