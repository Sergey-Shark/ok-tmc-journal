"""Run the operational journal in its own application window."""
import json
import os
import sys
import threading
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

from server import DB, Handler, VERSION, initialize

TITLE = 'Операционный контроль продукции'


def workplace_url():
    config = DB.resolve().with_name('workplace.json')
    if not config.is_file():
        return ''
    data = json.loads(config.read_text(encoding='utf-8-sig'))
    address = str(data.get('server','')).strip()
    url = urlsplit(address)
    if url.scheme not in ('http','https') or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError('Укажите адрес сервера http:// или https:// в workplace.json')
    return address


def show_error(message):
    if sys.platform == 'win32':
        from ctypes import windll

        windll.user32.MessageBoxW(None, message, TITLE, 0x10)
    else:
        print(f'{TITLE}: {message}', file=sys.stderr)


def run_window(source_path=None):
    import webview

    def open_window(url):
        webview.settings['ALLOW_DOWNLOADS'] = True
        title = TITLE + (' · ' + (VERSION.get('display_version') or VERSION['version']) if VERSION.get('version') else '')
        if os.environ.get('JOURNAL_DEMO'):
            title += ' · БАЗА С ПРИМЕРАМИ'
        elif os.environ.get('JOURNAL_REVIEW'):
            title += ' · ПРОВЕРКА ПРАВОК · ' + os.environ['JOURNAL_REVIEW']
        webview.create_window(title,url,width=1440,height=920,min_size=(720,500),maximized=True)
        webview.start(gui='edgechromium' if sys.platform=='win32' else None)

    address = '' if os.environ.get('JOURNAL_REVIEW') else workplace_url()
    if address:
        open_window(address)
        return
    initialize(source_path)
    with ThreadingHTTPServer(('127.0.0.1',0),Handler) as http:
        host,port = http.server_address
        worker = threading.Thread(target=http.serve_forever,daemon=True)
        worker.start()
        try:
            open_window(f'http://{host}:{port}/')
        finally:
            http.shutdown()
            worker.join()


if __name__ == '__main__':
    try:
        run_window(sys.argv[1] if len(sys.argv) > 1 else None)
    except Exception as error:
        show_error(f'Не удалось открыть журнал.\n\n{error}')
        raise SystemExit(1) from error
