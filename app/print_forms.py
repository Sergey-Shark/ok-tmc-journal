"""Print the journal's filled Excel templates on A4."""
import colorsys
import datetime as dt
import io
import os
from functools import lru_cache
from itertools import accumulate
from pathlib import Path
from threading import Lock
from xml.etree import ElementTree

import openpyxl
from PIL import Image
from openpyxl.drawing.spreadsheet_drawing import TwoCellAnchor
from openpyxl.styles.colors import COLOR_INDEX
from openpyxl.utils.cell import range_boundaries
from openpyxl.utils.units import EMU_to_inch
from reportlab.lib.colors import Color, HexColor, black
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas


class PrintError(RuntimeError):
    pass


FONT_DIRS = (
    Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts',
    Path('/usr/share/fonts/truetype/msttcorefonts'),
    Path('/usr/share/fonts/truetype/crosextra'),
    Path('/usr/share/fonts/truetype/liberation2'),
    Path('/usr/share/fonts/truetype/liberation'),
    Path('/usr/share/fonts/truetype/dejavu'),
    Path('/System/Library/Fonts/Supplemental'),
)
FONT_FILES = {
    'Calibri': ('calibri.ttf', 'calibrib.ttf', 'calibrii.ttf', 'calibriz.ttf'),
    'Carlito': ('Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Carlito-Italic.ttf', 'Carlito-BoldItalic.ttf'),
    'Arial': ('arial.ttf', 'arialbd.ttf', 'ariali.ttf', 'arialbi.ttf'),
    'LiberationSans': ('LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf',
                       'LiberationSans-Italic.ttf', 'LiberationSans-BoldItalic.ttf'),
    'DejaVuSans': ('DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'DejaVuSans-Oblique.ttf', 'DejaVuSans-BoldOblique.ttf'),
}
FONT_LOCK = Lock()


@lru_cache(maxsize=8)
def print_font(family, bold, italic):
    families = ['Calibri', 'Carlito', 'Arial'] if family == 'Calibri' else ['Arial']
    variant = int(bold) + 2 * int(italic)
    for candidate in [*families, 'LiberationSans', 'DejaVuSans']:
        for directory in FONT_DIRS:
            file = directory / FONT_FILES[candidate][variant]
            if file.is_file():
                name = f'OK-{candidate}-{variant}'
                with FONT_LOCK:
                    if name not in pdfmetrics.getRegisteredFontNames():
                        pdfmetrics.registerFont(TTFont(name, str(file)))
                return name
    raise PrintError('Для PDF нужен системный шрифт с кириллицей: Arial, Calibri, Liberation Sans или DejaVu Sans.')


def workbook_theme(book):
    namespace = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
    scheme = ElementTree.fromstring(book.loaded_theme).find('.//a:clrScheme', namespace)
    names = ('lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4',
             'accent5', 'accent6', 'hlink', 'folHlink')
    return [HexColor('#' + (color.get('lastClr') or color.get('val')))
            for color in (scheme.find('a:' + name, namespace)[0] for name in names)]


def print_color(color, theme):
    if color is None:
        return black
    if color.type == 'rgb':
        return HexColor('#' + color.rgb[-6:])
    if color.type == 'indexed' and color.indexed < len(COLOR_INDEX):
        return HexColor('#' + COLOR_INDEX[color.indexed][-6:])
    if color.type == 'theme':
        base = theme[color.theme]
        hue, lightness, saturation = colorsys.rgb_to_hls(*base.rgb())
        shade = lightness * (1 + color.tint) if color.tint < 0 else lightness + (1 - lightness) * color.tint
        return Color(*colorsys.hls_to_rgb(hue, shade, saturation))
    return black


def worksheet_positions(sheet, last_col, last_row):
    default_width = sheet.sheet_format.defaultColWidth or 8.43
    widths = [default_width] * (last_col + 1)
    for dimension in sheet.column_dimensions.values():
        for col in range(dimension.min, min(dimension.max, last_col + 1) + 1):
            widths[col - 1] = 0 if dimension.hidden else dimension.width
    cols = list(accumulate((int(width * 7) * .75 for width in widths), initial=0))
    heights = []
    for row in range(1, last_row + 2):
        dimension = sheet.row_dimensions.get(row)
        heights.append(0 if dimension and dimension.hidden else
                       (dimension.height if dimension and dimension.height is not None else sheet.sheet_format.defaultRowHeight))
    return cols, list(accumulate(heights, initial=0))


def wrap_text(text, width, font, size):
    lines = []
    for paragraph in text.split('\n'):
        if not paragraph:
            lines.append('')
            continue
        while paragraph:
            if pdfmetrics.stringWidth(paragraph, font, size) <= width:
                lines.append(paragraph)
                break
            lo, hi = 1, len(paragraph)
            while lo < hi:
                mid = (lo + hi + 1) // 2
                if pdfmetrics.stringWidth(paragraph[:mid], font, size) <= width:
                    lo = mid
                else:
                    hi = mid - 1
            split = paragraph.rfind(' ', 0, lo + 1)
            end = split if split > 0 else lo
            lines.append(paragraph[:end])
            paragraph = paragraph[end:].lstrip()
    return lines


def print_text(pdf, theme, cell, x, y, width, height, value):
    if isinstance(value, (dt.date, dt.datetime)):
        value = value.strftime('%d.%m.%Y')
    text = str(value).replace('\r\n', '\n').replace('\r', '\n').expandtabs(4)
    if not text.strip():
        return
    font = print_font(cell.font.name, bool(cell.font.b), bool(cell.font.i))
    size = cell.font.sz or 11
    align = cell.alignment
    padding = 2
    available = max(1, width - padding * 2)
    if align.wrap_text or '\n' in text:
        lines = wrap_text(text, available, font, size)
        while len(lines) * size * 1.14 > height - 2 and size > 1:
            size *= .9
            lines = wrap_text(text, available, font, size)
    else:
        lines = [text]
    widest = max(pdfmetrics.stringWidth(line, font, size) for line in lines)
    size *= min(1, available / max(widest, 1), max(1, height - 2) / (len(lines) * size * 1.14))
    leading = size * 1.14
    block = leading * len(lines)
    if align.vertical == 'top':
        baseline = y + height - 1 - size
    elif align.vertical == 'center':
        baseline = y + (height + block) / 2 - size
    else:
        baseline = y + block - size + 1
    pdf.setFillColor(print_color(cell.font.color, theme))
    pdf.setFont(font, size)
    for line in lines:
        if align.horizontal == 'center':
            pdf.drawCentredString(x + width / 2, baseline, line)
        elif align.horizontal == 'right' or (not align.horizontal and isinstance(cell.value, (int, float))):
            pdf.drawRightString(x + width - padding, baseline, line)
        else:
            pdf.drawString(x + padding, baseline, line)
        baseline -= leading


def print_image(image):
    rectangle = image.anchor.pic.blipFill.srcRect if image.anchor.pic else None
    content = io.BytesIO(image._data())
    if not rectangle or not any((rectangle.l, rectangle.t, rectangle.r, rectangle.b)):
        return ImageReader(content)
    with Image.open(content) as picture:
        width, height = picture.size
        crop = (round(width * (rectangle.l or 0) / 100000),
                round(height * (rectangle.t or 0) / 100000),
                round(width * (1 - (rectangle.r or 0) / 100000)),
                round(height * (1 - (rectangle.b or 0) / 100000)))
        return ImageReader(picture.crop(crop))


def description_rows(sheet, area, cols):
    # The first act page reserves B13:N37 for the written description.
    if sheet.title != 'Акт ОК' or area != (1, 1, 14, 50):
        return {}
    cell = sheet['B13']
    if not cell.value:
        return {}
    font = print_font(cell.font.name, bool(cell.font.b), bool(cell.font.i))
    text = cell.value.replace('\r\n', '\n').replace('\r', '\n').expandtabs(4)
    lines = wrap_text(text, cols[14] - cols[1] - 4, font, cell.font.sz or 11)
    if len(lines) > 25:
        lines[24:] = ['\n'.join(lines[24:])]
    return {(row, 2): (cell, line) for row, line in enumerate(lines, 13)}


def draw_page(pdf, sheet, area, cols, rows, theme):
    first_col, first_row, last_col, last_row = area
    page_width, page_height = landscape(A4) if sheet.page_setup.orientation == 'landscape' else A4
    left, top = sheet.page_margins.left * 72, sheet.page_margins.top * 72
    available_width = page_width - left - sheet.page_margins.right * 72
    available_height = page_height - top - sheet.page_margins.bottom * 72
    origin_x, origin_y = cols[first_col - 1], rows[first_row - 1]
    width, height = cols[last_col] - origin_x, rows[last_row] - origin_y
    scale = min(available_width / width, available_height / height)
    if sheet.print_options.horizontalCentered:
        left += (available_width - width * scale) / 2
    if sheet.print_options.verticalCentered:
        top += (available_height - height * scale) / 2

    pdf.setPageSize((page_width, page_height))
    pdf.saveState()
    pdf.translate(left - origin_x * scale, page_height - top + origin_y * scale)
    pdf.scale(scale, scale)
    merges = {(row, col): region for region in sheet.merged_cells.ranges
              for row, col in region.cells}
    description = description_rows(sheet, area, cols)
    text_cells = []
    borders = {}
    for line in sheet.iter_rows(min_row=first_row, max_row=last_row, min_col=first_col, max_col=last_col):
        for cell in line:
            col, row = cell.column, cell.row
            x, right, y, upper = cols[col - 1], cols[col], -rows[row], -rows[row - 1]
            if right == x or upper == y:
                continue
            region = merges.get((row, col))
            anchor = not region or (row, col) == (region.min_row, region.min_col)
            end_col = min(last_col, region.max_col) if region else col
            end_row = min(last_row, region.max_row) if region else row
            cell_width, bottom = cols[end_col] - x, -rows[end_row]
            if anchor and cell.fill.patternType == 'solid':
                pdf.setFillColor(print_color(cell.fill.fgColor, theme))
                pdf.rect(x, bottom, cell_width, upper - bottom, stroke=0, fill=1)
            style, value = description.get((row, col), (cell, cell.value))
            if value is not None:
                text_cells.append((style, x, bottom, cell_width, upper - bottom, value))
            for side, points, edge in ((cell.border.top, (x, upper, right, upper), not region or row == region.min_row),
                                      (cell.border.bottom, (x, y, right, y), not region or row == region.max_row),
                                      (cell.border.left, (x, y, x, upper), not region or col == region.min_col),
                                      (cell.border.right, (right, y, right, upper), not region or col == region.max_col)):
                if edge and side and side.style:
                    thickness = .9 if side.style == 'medium' else .45
                    if points not in borders or thickness > borders[points][0]:
                        borders[points] = (thickness, print_color(side.color, theme))
    for points, (thickness, color) in borders.items():
        pdf.setStrokeColor(color)
        pdf.setLineWidth(thickness)
        pdf.line(*points)
    for box in text_cells:
        print_text(pdf, theme, *box)

    for image in sheet._images:
        anchor = image.anchor
        if not isinstance(anchor, TwoCellAnchor):
            continue
        start, end = anchor._from, anchor.to
        if not (first_row <= start.row + 1 <= last_row and first_col <= start.col + 1 <= last_col):
            continue
        x1 = cols[start.col] + EMU_to_inch(start.colOff) * 72
        y1 = rows[start.row] + EMU_to_inch(start.rowOff) * 72
        x2 = cols[min(end.col, last_col)] + EMU_to_inch(end.colOff) * 72
        y2 = rows[min(end.row, last_row)] + EMU_to_inch(end.rowOff) * 72
        pdf.drawImage(print_image(image), x1, -y2, x2 - x1, y2 - y1, mask='auto')

    pdf.restoreState()
    pdf.showPage()


def render_pdf(payload):
    output = io.BytesIO()
    pdf = Canvas(output, pageCompression=1)
    book = openpyxl.load_workbook(io.BytesIO(payload), data_only=True)
    try:
        theme = workbook_theme(book)
        for sheet in book.worksheets:
            areas = [range_boundaries(area.coord) for area in
                     sorted(sheet._print_area.ranges, key=lambda area: (area.min_row, area.min_col))]
            if not areas:
                raise PrintError('В шаблоне не задана область печати.')
            cols, rows = worksheet_positions(sheet, max(area[2] for area in areas), max(area[3] for area in areas))
            for area in areas:
                draw_page(pdf, sheet, area, cols, rows, theme)
        pdf.save()
    finally:
        book.close()
    return output.getvalue()
