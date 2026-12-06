"""Synthetic Office round trip: use maintained libraries, never host files or network.
Executed inside the isolated Native worker, not inside the trusted Host.
"""
from pathlib import Path
from subprocess import run
from docx import Document
from openpyxl import Workbook, load_workbook
from reportlab.pdfgen import canvas

root = Path.cwd()
marker = "AYA_OFFICE_ROUNDTRIP"
doc = Document()
doc.add_heading("AYA SOFIA", 0)
doc.add_paragraph(marker)
doc.save(root / "report.docx")
assert Document(root / "report.docx").paragraphs[1].text == marker

book = Workbook()
sheet = book.active
sheet.append(["Item", "Amount"])
sheet.append([marker, 42])
book.save(root / "report.xlsx")
loaded = load_workbook(root / "report.xlsx", read_only=True, data_only=True)
try:
    assert tuple(next(loaded.active.iter_rows(min_row=2, max_row=2, values_only=True))) == (marker, 42)
finally:
    loaded.close()

pdf = canvas.Canvas(str(root / "report.pdf"))
pdf.drawString(72, 720, marker)
pdf.save()
result = run(["pdftotext", "-f", "1", "-l", "1", str(root / "report.pdf"), "-"],
             capture_output=True, timeout=5, check=True)
assert marker in result.stdout.decode("utf-8")
(root / "notes.txt").write_text(marker, encoding="utf-8")
assert (root / "notes.txt").read_text(encoding="utf-8") == marker
for name in ("report.docx", "report.xlsx", "report.pdf", "notes.txt"):
    assert 0 < (root / name).stat().st_size <= 2 * 1024 * 1024
print(marker)
