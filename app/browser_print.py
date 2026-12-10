"""Prepare the existing PDF forms for the browser's print dialog."""
import base64
import io
from contextlib import closing
from threading import Lock

import pypdfium2

from print_forms import PrintError


# PDFium does not support concurrent calls, including for different documents.
pdfium_lock = Lock()


def printable_pages(payload):
    pages = []
    try:
        with pdfium_lock, closing(pypdfium2.PdfDocument(payload)) as document:
            for index in range(len(document)):
                with closing(document[index]) as page:
                    width, height = page.get_size()
                    with closing(page.render(scale=4)) as bitmap, io.BytesIO() as output:
                        bitmap.to_pil().save(output, format='PNG')
                        image = base64.b64encode(output.getvalue()).decode('ascii')
                    pages.append({'width': round(width * 25.4 / 72, 3),
                                  'height': round(height * 25.4 / 72, 3), 'image': image})
    except pypdfium2.PdfiumError as error:
        raise PrintError('Не удалось подготовить страницы для печати') from error
    return {'pages': pages}
