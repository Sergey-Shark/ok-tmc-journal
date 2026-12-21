"""Print operational-control labels using the supplied 100 × 70 mm forms."""

import io
from datetime import date

from reportlab.lib.colors import HexColor, black
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas

from print_forms import print_font, wrap_text

LABEL_SIZE = (100 * mm, 70 * mm)
YELLOW = HexColor('#FFFF00')
GREEN = HexColor('#92D050')


def draw_label_text(pdf, value, x, top, width, height, size=7, *, centered=False, bold=True):
    text = ' '.join(str(value).split()) if value is not None else ''
    font = print_font('Arial', bold, False)
    left = x + 1.5
    usable_width = width - 3
    lines = wrap_text(text, usable_width, font, size)
    while len(lines) * size * 1.06 > height - 1 and size > 5.2:
        size -= .35
        lines = wrap_text(text, usable_width, font, size)
    # Keep exceptionally long values in their own cells.
    capacity = max(1, int((height - 1) / (size * 1.06)))
    if len(lines) > capacity:
        remaining = lines[:capacity]
        last = remaining[-1]
        while last and len(wrap_text(last + '…', usable_width, font, size)) > 1:
            last = last[:-1]
        lines = [*remaining[:-1], last.rstrip() + '…']
    pdf.setFont(font, size)
    step = size * 1.06
    position = LABEL_SIZE[1] - top - (height - len(lines) * step) / 2 - size * .85
    for line in lines:
        if centered:
            pdf.drawCentredString(x + width / 2, position, line)
        else:
            pdf.drawString(left, position, line)
        position -= step


def draw_label(pdf, task):
    fields, card = task['fields'], task['card']
    nonconforming = card['np'] > 0
    width, height = LABEL_SIZE
    margin = 3
    left = width * .355
    right = width - margin
    content_width = right - left
    split = left + content_width * .37
    value_width = content_width * .22
    date_text = date.fromisoformat(card['date']).strftime('%d.%m.%Y')

    pdf.setFillColor(YELLOW if nonconforming else GREEN)
    pdf.rect(0, 0, width, height, fill=1, stroke=0)
    pdf.setStrokeColor(black)
    pdf.setLineWidth(.35)
    pdf.rect(.6, .6, width - 1.2, height - 1.2)
    pdf.setFillColor(black)

    draw_label_text(pdf, 'НЕ БРАТЬ' if nonconforming else 'СООТВЕТСТВУЕТ', margin, 3,
                    width - 2*margin, 17, 15, centered=True)
    draw_label_text(pdf, 'В РАБОТУ ДО ПРИНЯТИЯ РЕШЕНИЯ' if nonconforming else 'РАЗРЕШЕНО К ИСПОЛЬЗОВАНИЮ',
                    margin, 20, width - 2*margin, 12, 9.2, centered=True)

    def rule(x1, x2, y):
        pdf.line(x1, height - y, x2, height - y)

    def field(name, value, top, row_height):
        draw_label_text(pdf, name, margin, top, left - margin, row_height)
        draw_label_text(pdf, value or '—', left, top, content_width, row_height, 7.7)
        rule(left, right, top + row_height)

    def counts(name, value, side_name, side_value, top):
        row_height = 18
        draw_label_text(pdf, name, margin, top, left - margin, row_height)
        draw_label_text(pdf, value, left, top, split - left, row_height, 8, centered=True)
        rule(left, split, top + row_height)
        if side_name:
            draw_label_text(pdf, side_name, split + 2, top, right - value_width - split - 2, row_height)
            draw_label_text(pdf, side_value, right - value_width, top, value_width, row_height, 7.5, centered=True)
            rule(right - value_width, right, top + row_height)

    field('Наименование ТМЦ по КД', fields.get('drawing') or fields.get('product'), 34, 20)
    field('Обозначение ТМЦ', fields.get('designation'), 54, 15)
    counts('Кол-во изделий в партии, шт.', task['quantity'], 'Код КИС (НН)', fields.get('kis') or '—', 69)
    counts('Кол-во проверенных изделий, шт.', card['checked'],
           'Количество НП, шт.' if nonconforming else '', card['np'], 87)
    serials = dict.fromkeys(x['serial'] for x in card.get('findings',[]))
    field('№ изделия / серия', ', '.join(serials) or fields.get('serial'), 105, 16)

    draw_label_text(pdf, 'Наименование производственной операции', margin, 121, left - margin, 24)
    draw_label_text(pdf, fields.get('operation') or '—', left, 121, split-left, 24, 7.6)
    draw_label_text(pdf, '№ производственной операции', split+1, 121, right-value_width-split-1, 24)
    draw_label_text(pdf, fields.get('operation_no') or '—', right-value_width, 121, value_width, 24, 7.5, centered=True)
    for x in (split, right-value_width):
        pdf.line(x, height-121, x, height-145)
    rule(left, right, 145)

    field('Проект применения', fields.get('project'), 145, 15)
    field('Сотрудник ОТК', task.get('inspector'), 160, 15)
    draw_label_text(pdf, 'ФИО', left, 175, content_width, 8, 6, centered=True, bold=False)
    draw_label_text(pdf, 'Дата контроля', margin, 183, left-margin, 12)
    draw_label_text(pdf, date_text, left, 183, split-left, 12, 7.5, centered=True)
    if nonconforming:
        draw_label_text(pdf, '№ акта НП', split+2, 183, right-value_width-split-2, 12)
        draw_label_text(pdf, (task.get('act') or {}).get('number') or '—',
                        right-value_width, 183, value_width, 12, 7.1, centered=True)
    pdf.showPage()


def render_labels(tasks):
    output = io.BytesIO()
    pdf = Canvas(output, pagesize=LABEL_SIZE, pageCompression=1)
    pdf.setTitle('Ярлыки операционного контроля')
    pdf.setViewerPreference('PrintScaling', 'None')
    for task in tasks:
        draw_label(pdf, task)
    pdf.save()
    return output.getvalue()
