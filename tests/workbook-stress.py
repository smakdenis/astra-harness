"""Exercise the actual Astra workbook process under its existing 30 s limit."""
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font


def fixture(source, size):
    wb = Workbook()
    sheet = wb.active
    sheet.title = "Лоты"
    sheet.append(["ID", "Цена"])
    sheet.freeze_panes = "B2"
    for i in range(size):
        sheet.append([f"KEY-{i:05}", i * 7 + 1])
        if i % 23 == 0:
            sheet.cell(3*i + 2, 2).font = Font(bold=True, color="005544")
        # A later duplicate does not authorize replacing the first price.
        sheet.append([f"KEY-{i:05}", -5])
        sheet.append([f"KEY-{i // 2:05}", 0])
    sheet.append(["Итого", f"=SUM(B2:B{3*size+1})"])
    sheet.cell(3*size + 2, 2).number_format = "#,##0.00"
    control = wb.create_sheet("Сверка")
    control.sheet_state = "veryHidden"
    control["A1"] = "CANARY-CONTROL-TAB"
    wb.save(source)


def verify(target, size):
    wb = load_workbook(target, data_only=False)
    sheet = wb["Лоты"]
    assert wb.sheetnames == ["Лоты", "Сверка"]
    assert wb["Сверка"].sheet_state == "veryHidden" and wb["Сверка"]["A1"].value == "CANARY-CONTROL-TAB"
    assert sheet.max_row == size+2 and sheet.freeze_panes == "B2"
    for i in range(size):
        assert sheet.cell(i+2, 1).value == f"KEY-{i:05}"
        price = sheet.cell(i+2, 2)
        assert price.value == i*7+1 and bool(price.font.bold) == (i % 23 == 0)
    assert sheet.cell(size+2, 2).value == f"=SUM(B2:B{size+1})"
    assert sheet.cell(size+2, 2).number_format == "#,##0.00"


def main():
    plugin = Path(__file__).resolve().parents[1]/"package/project/.opencode/plugins/astra-auto/xlsx.py"
    with tempfile.TemporaryDirectory() as directory:
        source, target = (Path(directory)/f for f in ("input.xlsx", "output.xlsx"))
        sizes = (1, 4000, 30000) if "--large" in sys.argv else (1, 4000)
        for size in sizes:
            fixture(source, size)
            before = source.read_bytes()
            started = time.monotonic()
            output = subprocess.check_output([sys.executable, "-I", str(plugin), str(source), "Лоты", str(target)], timeout=30)
            elapsed = time.monotonic() - started
            data = json.loads(output)
            assert source.read_bytes() == before and b"CANARY" not in output
            assert (data["before"], data["after"]) == (3*size, size)
            assert data["total"] == sum(i*7+1 for i in range(size))
            verify(target, size)
            target.unlink()
            print(f"XLSX_OK {3*size} -> {size}, {elapsed:.3f}s", flush=True)
        fixture(source, 2)
        wb = load_workbook(source)
        wb["Сверка"]["A2"] = "=Лоты!B3"
        wb.save(source)
        before = source.read_bytes()
        failed = subprocess.run([sys.executable, "-I", str(plugin), str(source), "Лоты", str(target)],
                                timeout=30, capture_output=True)
        assert failed.returncode and b"Unsupported workbook" in failed.stderr
        assert source.read_bytes() == before and not target.exists()
        print("XLSX_OK cross-sheet reference rejected before writing")


if __name__ == "__main__":
    main()
