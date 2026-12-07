"""Run the operational journal in its own application window."""
import os
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from server import Handler, VERSION, initialize

TITLE = 'Журнал операционного контроля ТМЦ'


def choose_workbook():
    from tkinter import Tk, filedialog

    root = Tk()
    root.withdraw()
    try:
        return filedialog.askopenfilename(
            parent=root,
            title='Выберите исходную книгу «Журнал ОК ТМЦ»',
            filetypes=[('Книга Excel', '*.xlsx')],
        )
    finally:
        root.destroy()


def show_error(message):
    if sys.platform == 'win32':
        from ctypes import windll

        windll.user32.MessageBoxW(None, message, TITLE, 0x10)
    else:
        print(f'{TITLE}: {message}', file=sys.stderr)


def run_window(source_path=None):
    import webview

    if not initialize(source_path):
        workbook = choose_workbook()
        if not workbook:
            return
        initialize(Path(workbook))

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as http:
        host, port = http.server_address
        worker = threading.Thread(target=http.serve_forever, daemon=True)
        worker.start()
        try:
            webview.settings['ALLOW_DOWNLOADS'] = True
            title = TITLE + (' · ' + VERSION['version'] if VERSION.get('version') else '')
            if os.environ.get('JOURNAL_REVIEW'):
                title += ' · ПРОВЕРКА ПРАВОК · ' + os.environ['JOURNAL_REVIEW']
            webview.create_window(title, f'http://{host}:{port}/', width=1440,
                                  height=920, min_size=(760, 550))
            webview.start(gui='edgechromium' if sys.platform == 'win32' else None)
        finally:
            http.shutdown()
            worker.join()


if __name__ == '__main__':
    try:
        run_window(sys.argv[1] if len(sys.argv) > 1 else None)
    except Exception as error:
        show_error(f'Не удалось открыть журнал.\n\n{error}')
        raise SystemExit(1) from error
