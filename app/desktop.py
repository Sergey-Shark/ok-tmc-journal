"""Run the operational journal in its own application window."""
import json
import os
import re
import secrets
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path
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
    demo = (os.environ.get('JOURNAL_DEMO') == '1' and folder.name == 'review-demo-saved'
            and (folder / 'demo.json').is_file() and DB.stat().st_nlink == 1)

    def employees(db):
        # Only the isolated review copy gets extra identities. Keep historical
        # employees intact even when they no longer appear in the picker.
        roster = db.execute("""
            SELECT id,name_key,name,position FROM staff_directory WHERE directory='otk' ORDER BY id
        """).fetchall()
        positions = {key:position for _,key,_,position in roster}
        names = {workflow.employee_name_key(name) for name, in
                 db.execute("SELECT name FROM employees WHERE secret<>''")}
        for employee_id,key,name,position in roster:
            if key in names:
                continue
            role = ('head' if position in ('Начальник ОТК',workflow.DEPUTY_POSITION) else
                    'inspector' if workflow.inspector_position(position) else 'engineer')
            login = f'review-otk-{employee_id}-'+secrets.token_hex(4)
            workflow.create_user(db,login,name,role,secrets.token_urlsafe(24))

        rows = db.execute("""SELECT id,name,role,login FROM employees WHERE secret<>''
                             ORDER BY login=? DESC,name,id""",(setup['login'],)).fetchall()
        users, labels = [], []
        people = workflow.act_people.directory(db)
        for i,name,role,login in rows:
            position = positions.get(workflow.employee_name_key(name))
            if role in ('head','engineer','inspector') and position is None:
                continue
            title = position or workflow.ROLES.get(role,role)
            if workflow.is_shop_master(people,(i,name,role)):
                title = people[i]['position']
            users.append((i,name,role,login))
            labels.append(dict(id=i,label=name if name.startswith('Проверка — ') else name+' · '+title))
        return users,labels

    with database() as db:
        if not db.execute("SELECT 1 FROM employees WHERE login=? AND role='admin' AND secret<>''",
                          (setup['login'],)).fetchone():
            return Handler, '/'
        users,labels = employees(db)
        state = {}
        if demo:
            db.execute("CREATE TABLE IF NOT EXISTS demo_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            state = dict(db.execute("SELECT key,value FROM demo_state"))
    if not users or users[0][3]!=setup['login'] or users[0][2]!='admin':
        return Handler, '/'
    marker.unlink()
    accounts = {row[0]:row[:3] for row in users}
    selected = next((i for i,_,_,login in users if login==state.get('demo_user',setup['login'])), None)
    route_pattern = r'#[A-Za-z]+(?:/[A-Za-z0-9_-]+){0,3}'
    route = state.get('demo_route','') if selected else ''
    if not re.fullmatch(route_pattern,route):
        route = ''

    def reset_examples():
        # Rebuild with today's dates. SQLite commits the replacement in one transaction.
        with tempfile.TemporaryDirectory(prefix='review-reset-',dir=folder.parent) as temp:
            fresh = Path(temp) / DB.name
            books = [folder / 'Журнал ОК ТМЦ.xlsx', folder / 'Замечания по производству. Качество производства.xlsx']
            subprocess.run([sys.executable, str(Path(__file__).with_name('server.py')), '--review-accounts', *books],
                           env=dict(os.environ,JOURNAL_DB=str(fresh)),check=True,timeout=180)
            with closing(sqlite3.connect(fresh)) as source, database() as target:
                with source:
                    rows,new_labels = employees(source)
                if not rows or rows[0][3]!=setup['login'] or rows[0][2]!='admin':
                    raise ValueError('Нет учебного администратора')
                source.execute("CREATE TABLE demo_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
                source.backup(target)
            accounts.clear()
            accounts.update({row[0]:row[:3] for row in rows})
            labels[:] = new_labels
            ReviewWindow.current = rows[0][0]

    start = '/open-review/'+secrets.token_urlsafe(32)
    lock = threading.Lock()

    class ReviewWindow(Handler):
        entry = start
        current = selected or users[0][0]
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
                with database() as db:
                    workflow.record_desk_login(db,self.current)
                ReviewWindow.entry = None
            self.send_response(303)
            self.send_header('Location','/'+route)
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
                self.persistent_demo = demo
                return True,accounts[self.current]
            return super().identity()

        def do_POST(self):
            if not self.path.startswith('/api/review-user/') and not (
                    demo and self.path in ('/api/demo-route','/api/demo-reset')):
                return super().do_POST()
            self.identity()
            key = self.path.rsplit('/',1)[-1]
            if (not getattr(self,'review_users',None) or self.headers.get('Sec-Fetch-Site')=='cross-site'
                    or self.headers.get('Origin')!=f'http://127.0.0.1:{self.server.server_port}'):
                self.json({'error':'Смена сотрудника недоступна'},403)
                return
            with lock:
                self.review_action(key)

        def review_action(self,key):
            if self.path == '/api/demo-reset':
                if self.headers.get('X-Reset-Demo') != 'confirm':
                    self.json({'error':'Подтвердите сброс'},400)
                    return
                try:
                    reset_examples()
                except (OSError,ValueError,sqlite3.Error,subprocess.SubprocessError):
                    self.json({'error':'Не удалось восстановить примеры. Проверьте исходные книги.'},500)
                    return
                self.json({'ok':True})
                return
            if self.path == '/api/demo-route':
                screen = self.headers.get('X-Demo-Route','')
                if not re.fullmatch(route_pattern,screen) or len(screen)>120:
                    self.json({'error':'Неизвестный экран'},400)
                    return
                if self.headers.get('X-Demo-User') == str(self.current):
                    with database() as db:
                        db.execute("INSERT OR REPLACE INTO demo_state VALUES ('demo_route',?)",(screen,))
                self.json({'ok':True})
                return
            if not key.isascii() or not key.isdigit() or len(key)>19 or int(key) not in accounts:
                self.json({'error':'Сотрудник не найден'},404)
                return
            if demo:
                with database() as db:
                    db.execute("INSERT OR REPLACE INTO demo_state SELECT 'demo_user',login FROM employees WHERE id=?",(int(key),))
                    db.execute("INSERT OR REPLACE INTO demo_state VALUES ('demo_route','#desk')")
            with database() as db:
                workflow.record_desk_login(db,int(key))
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
