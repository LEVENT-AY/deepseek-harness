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
from PIL import Image
from zipfile import ZipFile
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import arabic_reshaper
from bidi.algorithm import get_display
font = next(Path('/usr/share/fonts/truetype').rglob('Amiri-Regular.ttf'))
pdfmetrics.registerFont(TTFont('AyaAmiri', str(font)))
arabic = chr(0x0645)+chr(0x0631)+chr(0x062d)+chr(0x0628)+chr(0x0627)
shaped = get_display(arabic_reshaper.reshape(arabic))
assert shaped and shaped != arabic
c = canvas.Canvas(str(root / 'arabic.pdf'))
c.setFont('AyaAmiri', 16)
c.drawRightString(500, 720, shaped)
c.save()
assert b'/FontFile2' in (root / 'arabic.pdf').read_bytes()
Image.new('RGB', (32, 32)).save(root / 'image.png')
with Image.open(root / 'image.png') as im:
    assert im.size == (32, 32)
with ZipFile(root / 'bundle.zip', 'w') as z:
    for name in ('report.pdf', 'arabic.pdf', 'report.docx', 'report.xlsx', 'image.png'):
        z.write(root / name, name)
with ZipFile(root / 'bundle.zip') as z:
    assert z.testzip() is None and len(z.namelist()) == 5
print('AYA_OFFLINE_ARABIC_AND_ARCHIVE_PASS')
print(marker)
