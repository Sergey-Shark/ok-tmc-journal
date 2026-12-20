"""Run the operational journal in its own application window."""
import json
import os
import secrets
from http.cookies import SimpleCookie
import sys
import threading
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

from server import DB, Handler, VERSION, database, initialize, workflow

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


def window_handler():
    """Only a prepared local test copy can start a password-free window."""
    revision = os.environ.get('JOURNAL_REVIEW')
    folder = DB.resolve().parent
    marker = folder / 'review-window.json'
    if not (revision and folder.name.startswith('review-') and folder.parent.name=='.updates'
            and DB.name=='journal.sqlite3' and marker.is_file()):
        return Handler, '/'
    setup = json.loads(marker.read_text(encoding='utf-8'))
    if setup.get('revision')!=revision or setup.get('db')!=str(DB.resolve()):
        return Handler, '/'
    with database() as db:
        users = db.execute("""SELECT id,name,role,login FROM employees WHERE secret<>''
                              ORDER BY login=? DESC,name,id""",(setup['login'],)).fetchall()
    if not users or users[0][3]!=setup['login'] or users[0][2]!='admin':
        return Handler, '/'
    marker.unlink()
    accounts = {row[0]:row[:3] for row in users}
    labels = [dict(id=i,label=name if name.startswith('Проверка — ') else name+' · '+workflow.ROLES.get(role,role))
              for i,name,role,_ in users]
    start = '/open-review/'+secrets.token_urlsafe(32)
    lock = threading.Lock()

    class ReviewWindow(Handler):
        entry = start
        current = users[0][0]
        token = secrets.token_urlsafe(32)

        @property
        def cookie_name(self):
            return f'ok_review_{self.server.server_port}'

        def do_GET(self):
            if not self.path.startswith('/open-review/'):
                return super().do_GET()
            with lock:
                if self.path!=ReviewWindow.entry:
                    self.json({'error':'Ссылка недействительна'},403)
                    return
                ReviewWindow.entry = None
            self.send_response(303)
            self.send_header('Location','/')
            self.send_header('Cache-Control','no-store')
            self.send_header('Referrer-Policy','no-referrer')
            self.send_header('Set-Cookie',f'{self.cookie_name}={self.token}; Path=/; HttpOnly; SameSite=Strict')
            self.end_headers()

        def log_request(self,*args):
            if not getattr(self,'path','').startswith('/open-review/'):
                super().log_request(*args)

        def identity(self):
            jar = SimpleCookie(self.headers.get('Cookie',''))
            cookie = jar.get(self.cookie_name)
            if cookie and secrets.compare_digest(cookie.value.encode(),self.token.encode()):
                self.review_users = labels
                return True,accounts[self.current]
            return super().identity()

        def do_POST(self):
            if not self.path.startswith('/api/review-user/'):
                return super().do_POST()
            self.identity()
            key = self.path.rsplit('/',1)[-1]
            if (not getattr(self,'review_users',None) or self.headers.get('Sec-Fetch-Site')=='cross-site'
                    or self.headers.get('Origin')!=f'http://127.0.0.1:{self.server.server_port}'):
                self.json({'error':'Смена сотрудника недоступна'},403)
                return
            if not key.isascii() or not key.isdigit() or len(key)>19 or int(key) not in accounts:
                self.json({'error':'Сотрудник не найден'},404)
                return
            ReviewWindow.current = int(key)
            self.json({'ok':True})

    return ReviewWindow,start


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
    handler,path = window_handler()
    with ThreadingHTTPServer(('127.0.0.1',0),handler) as http:
        host,port = http.server_address
        worker = threading.Thread(target=http.serve_forever,daemon=True)
        worker.start()
        try:
            open_window(f'http://{host}:{port}{path}')
        finally:
            http.shutdown()
            worker.join()


if __name__ == '__main__':
    try:
        run_window(sys.argv[1] if len(sys.argv) > 1 else None)
    except Exception as error:
        show_error(f'Не удалось открыть журнал.\n\n{error}')
        raise SystemExit(1) from error
