from urllib.parse import quote
import datetime as dt
import os
from collections import Counter
from contextlib import closing, contextmanager
from xml.etree.ElementTree import ParseError
import io
import json
import re
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import openpyxl

import act_people
import workflow
import tracker
import desk_center
import staff_directory
from browser_print import printable_pages
from print_forms import PrintError, render_pdf
from print_labels import render_labels

DICTIONARIES = ('Код дефекта НП', 'Код причины НП')
PRODUCTION_COLUMNS = {'area':17, 'operation':12, 'operation_no':13}
RISK_COLUMNS = {1, 2, 4, 12, 13, 19, 20, 45, *range(21, 43)}

ROOT = Path(__file__).resolve().parent
VERSION_FILE = ROOT.parent / 'version.json'
VERSION = json.loads(VERSION_FILE.read_text(encoding='utf-8')) if VERSION_FILE.is_file() else {}
DB = Path(os.environ.get('JOURNAL_DB', ROOT / 'journal.sqlite3'))
EXTRA = ['Причина отклонения', 'Технологические корректирующие действия',
         'Конструкторские корректирующие действия', 'Ответственный', 'Срок',
         'Результат', 'Статус', 'Ссылка']
PDM = ['№ Акта НП', 'Наименование файла', 'Начало согласования', 'Завершение согласования',
       'Комментарий (обзор)', 'Комментарий', 'Переход', 'Состояние', 'Пользователь',
       'Дней на этапе', 'Минут на этапе', 'Дней согласования документа']


def clean(value):
    if isinstance(value, dt.datetime):
        return value.date().isoformat()
    value = value.strip() if isinstance(value, str) else value
    return '' if value in (None, '-', '—') else value


def date(value):
    if isinstance(value, dt.datetime):
        return value.date().isoformat()
    for fmt in ('%Y-%m-%d', '%d.%m.%Y', '%d/%m/%Y'):
        try:
            return dt.datetime.strptime(str(value).strip(), fmt).date().isoformat()
        except ValueError:
            pass
    return ''


def workbook(source):
    with zipfile.ZipFile(source) as archive:
        if sum(item.file_size for item in archive.infolist()) > 600_000_000:
            raise ValueError('Книга Excel слишком велика')
    source.seek(0)
    book = openpyxl.load_workbook(source, read_only=True, data_only=True, keep_links=False)
    try:
        if 'Замечания' in book and 'Журнал ОК' not in book:
            return production_remarks(book['Замечания'])
        sheet = book['Журнал ОК'] if 'Журнал ОК' in book else book.worksheets[0]
        sheet.reset_dimensions()
        rows = sheet.iter_rows(values_only=True)
        headers = list(next(rows, ()))[:54]
        if len(headers) != 54 or 'Дата контроля' not in str(headers[1]) or 'Количество НП' not in str(headers[20]):
            raise ValueError('Ожидается структура листа «Журнал ОК» из исходной книги')
        records = []
        for raw in rows:
            if len(raw) > 2 and (day := date(raw[1])) and (clean(raw[0]) or clean(raw[2])):
                row = [clean(v) for v in raw[:62]]
                row.extend([''] * (62 - len(row)))
                row[1] = day
                records.append(row)
        if not records:
            raise ValueError('В книге нет записей с датой контроля')
        dictionaries = {}
        for name in ('Код дефекта НП', 'Код причины НП'):
            dictionaries[name] = {}
            if name in book:
                for row in book[name].iter_rows(min_row=2, max_col=2, values_only=True):
                    code, description = map(clean, row)
                    if code and description:
                        dictionaries[name][str(code).upper()] = description
        stages = []
        if 'Этапы PDM' in book:
            for row in book['Этапы PDM'].iter_rows(min_row=2, max_col=len(PDM), values_only=True):
                if clean(row[0]):
                    stages.append([v.isoformat(sep=' ', timespec='minutes') if isinstance(v, dt.datetime) else clean(v) for v in row])
        return [' '.join(str(v).split()) for v in headers] + EXTRA, dictionaries, records, stages
    finally:
        book.close()


REMARK_FIELDS = ('number', 'designation', 'mtp', 'date', 'author', 'codes', 'description',
                 'operation', 'operation_name', 'act', 'cause', 'technical', 'design',
                 'owner', 'deadline', 'result', 'status', 'tracker')


def production_remarks(sheet):
    rows = sheet.iter_rows(min_row=3, max_col=19, values_only=True)
    titles = [''.join(str(value).lower().split()) for value in next(rows, ())]
    required = {2: 'обозначениедсе', 7: 'замечание', 10: '№акта',
                12: 'технологическиекорректирующиедействия',
                13: 'конструкторскиекорректирующиедействия', 17: 'статус'}
    if not titles or any(titles[index] != title for index, title in required.items()):
        raise ValueError('Ожидается исходная структура листа «Замечания»')
    next(rows, None)
    records = []
    for row in rows:
        values = [clean(value) for value in row[1:19]]
        if any(values[1:]):
            records.append(dict(zip(REMARK_FIELDS, values)))
    if not records:
        raise ValueError('На листе «Замечания» нет данных')
    return records


@contextmanager
def database():
    with closing(sqlite3.connect(DB)) as connection, connection:
        connection.execute("PRAGMA foreign_keys=ON")
        yield connection


def encode(data):
    return json.dumps(data, ensure_ascii=False)


def import_file(source, actor=None):
    parsed = workbook(source)
    if isinstance(parsed, list):
        with database() as connection:
            connection.execute('BEGIN IMMEDIATE')
            payload = encode(parsed)
            previous = connection.execute("SELECT value FROM meta WHERE key='production_remarks'").fetchone()
            changed = previous is None or previous[0] != payload
            if changed:
                connection.execute("INSERT OR REPLACE INTO meta VALUES ('production_remarks', ?)", (payload,))
                if actor is not None:
                    log_action(connection, actor, 'Импорт замечаний по производству', f'Строк: {len(parsed)}')
        return {'records': 0, 'stages': 0, 'remarks': len(parsed), 'changed': changed}
    headers, dictionaries, records, stages = parsed
    with database() as connection:
        connection.execute('BEGIN IMMEDIATE')
        for key, value in [('headers', headers), *dictionaries.items()]:
            previous = connection.execute('SELECT value FROM meta WHERE key=?', (key,)).fetchone()
            if isinstance(value, dict) and previous:
                value = {**value, **json.loads(previous[0])}
            connection.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (key, encode(value)))
        added = []
        for table, rows in [('records', records), ('stages', stages)]:
            existing = Counter(v[0] for v in connection.execute(f'SELECT data FROM {table}'))
            new = []
            for row in rows:
                payload = encode(row)
                if existing[payload]:
                    existing[payload] -= 1
                else:
                    new.append((payload,))
            connection.executemany(f'INSERT INTO {table}(data) VALUES (?)', new)
            added.append(len(new))
        if actor is not None:
            log_action(connection, actor, 'Импорт Excel', f'Записей: {added[0]}, этапов: {added[1]}')
    return {'records': added[0], 'stages': added[1]}


def production_operation_numbers(value):
    return [workflow.format_operation_number(part) for part in re.split(r'[,;/\s]+', str(value))
            if re.fullmatch(r'[0-9]+', part)]


def production_catalog(connection, records, additions):
    values = {key: set() for key in PRODUCTION_COLUMNS}
    for key, index in PRODUCTION_COLUMNS.items():
        values[key].update(row[index] for _, *row in records if index < len(row))
        values[key].update(additions.get(key, ()))
    for (payload,) in connection.execute('SELECT data FROM control_request_items UNION ALL SELECT data FROM control_tasks'):
        fields = json.loads(payload)
        for key in values:
            values[key].add(fields.get(key, ''))
    numbers = {part for value in values.pop('operation_no') for part in production_operation_numbers(value)}
    return {**{key: sorted({str(clean(value)) for value in options if clean(value) != ''})
               for key, options in values.items()},
            'operation_no': sorted(numbers, key=lambda value: (len(value), value))}


def load(*, master=False, include_catalog=False):
    with database() as connection:
        payload = {k: json.loads(v) for k, v in connection.execute('SELECT key,value FROM meta')}
        additions = payload.pop('production_catalog_additions', {})
        payload.pop('vk_staff_directory_seeded', None)
        if not master:
            payload['production_remarks'] = payload.get('production_remarks', []) + workflow.native_remarks(connection)
        for table in ('records', 'stages'):
            if master and table == 'stages':
                continue
            payload[table] = [[i, *json.loads(v)] for i, v in connection.execute(f'SELECT id,data FROM {table} ORDER BY id')]
        if include_catalog:
            catalog = production_catalog(connection, payload['records'], additions)
            if not master:
                payload['staff_directory'] = staff_directory.catalog(connection)
                payload['instruments'] = list(workflow.INSTRUMENTS.values())
    if master:
        # Risk history needs only these journal fields. Hide full records and register metadata.
        history = [[index, *(value if col in RISK_COLUMNS else '' for col, value in enumerate(row))]
                   for index, (_, *row) in enumerate(payload['records'], 1)]
        payload = {'headers': payload['headers'], 'records': history, **{key: payload.get(key, {}) for key in DICTIONARIES}}
    if include_catalog:
        payload['production_catalog'] = catalog
    return payload


def export(selection):
    data = load()
    book = openpyxl.Workbook(write_only=True)
    records = book.create_sheet('Журнал ОК')
    records.append(data['headers'])
    ids = set(selection['ids']) if 'ids' in selection else None
    acts = set()
    for id_, *row in data['records']:
        if ids is None or id_ in ids:
            acts.add(str(row[44]))
            records.append([excel_cell(records, v) for v in row])
    for name in ('Код дефекта НП', 'Код причины НП'):
        sheet = book.create_sheet(name)
        sheet.append([name, 'Описание'])
        for key, value in data.get(name, {}).items():
            sheet.append([excel_cell(sheet, key), excel_cell(sheet, value)])
    stages = book.create_sheet('Этапы PDM')
    stages.append(PDM)
    for _, *row in data['stages']:
        if ids is None or str(row[0]) in acts:
            stages.append([excel_cell(stages, v) for v in row])
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def excel_cell(sheet, value):
    cell = openpyxl.cell.WriteOnlyCell(sheet, value=value)
    if isinstance(value, str):
        cell.data_type = 's'
    return cell


def log_action(connection, actor, action, target):
    connection.execute('INSERT INTO audit(actor,action,target) VALUES (?,?,?)',
                       (actor or '—', action, str(target)))


class Handler(BaseHTTPRequestHandler):
    def send(self, body, content_type, status=200, filename=None, cookie=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if filename:
            self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
        if cookie is not None:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(body)

    def json(self, body, status=200, cookie=None):
        self.send(encode(body).encode(), 'application/json; charset=utf-8', status, cookie=cookie)

    def identity(self):
        with database() as connection:
            return workflow.enabled(connection), workflow.signed_in(connection, self.headers.get('Cookie',''))

    def cookie(self, value, lifetime):
        secure = '; Secure' if self.headers.get('X-Forwarded-Proto') == 'https' else ''
        return f'ok_session={value}; Path=/; Max-Age={lifetime}; HttpOnly; SameSite=Strict{secure}'

    def do_GET(self):
        static = {'/work-calendar.js': ('work-calendar.js','text/javascript'),
                  '/desk-center.js': ('desk-center.js','text/javascript'), '/desk-center.css': ('desk-center.css','text/css'), '/tracker.js': ('tracker.js','text/javascript'), '/tracker.css': ('tracker.css','text/css'), '/': ('index.html', 'text/html'), '/app.js': ('app.js', 'text/javascript'),
                  '/style.css': ('style.css', 'text/css'), '/reports.js': ('reports.js', 'text/javascript'), '/act-editor.js': ('act-editor.js','text/javascript'), '/workflow.js': ('workflow.js','text/javascript'),
                  '/journal.js': ('journal.js','text/javascript'), '/requests.js': ('requests.js','text/javascript'),
                  '/control-registers.js': ('control-registers.js','text/javascript'),
                  '/head-desk.js': ('head-desk.js','text/javascript'),
                  '/inspector-desk.js': ('inspector-desk.js','text/javascript'),
                  '/engineer-desk.js': ('engineer-desk.js','text/javascript')}
        shared, user = self.identity() if self.path.startswith('/api/') else (False,None)
        if self.path == '/api/session':
            self.json({'shared':shared,'user':dict(id=user[0],name=user[1],role=user[2]) if user else None})
            return
        if shared and not user:
            self.json({'error':'Войдите под своей учётной записью'},401)
            return
        master = bool(user and user[2]=='planner')
        if master and self.path.startswith('/api/') and self.path not in ('/api/data', '/api/workflow'):
            self.json({'error':'Раздел недоступен для этой роли'},403)
            return
        if self.path.startswith('/api/tracker'):
            try:
                workflow.authorize(user, ('head','engineer','inspector'))
                with database() as connection:
                    if self.path == '/api/tracker':
                        self.json(tracker.registry(connection,user))
                        return
                    match = re.fullmatch(r'/api/tracker/([0-9]{1,18})/([0-9]{1,18})',self.path)
                    if not match:
                        raise workflow.WorkflowError('Файл не найден',404)
                    name,content = tracker.attachment(connection,user,*map(int,match.groups()))
                    self.send(content,'application/octet-stream',filename=quote(name,safe=''))
            except workflow.WorkflowError as error:
                self.json({'error':str(error)},error.status)
            return
        if self.path == '/api/data':
            participants = None
            if user and not master:
                with database() as connection:
                    participants = dict(rows=list(act_people.directory(connection).values()),
                        roles={k:workflow.ROLES[k] for k in act_people.HELP}, tips=act_people.HELP)
            self.json({**load(master=master, include_catalog=True), 'participants':participants, 'version': VERSION.get('version'), 'display_version': VERSION.get('display_version'), 'review': os.environ.get('JOURNAL_REVIEW'),
                       'review_users':getattr(self,'review_users',None),
                       'training_tool':workflow.TRAINING_TOOL if getattr(self,'review_users',None) and not master else None,
                       'persistent_demo':getattr(self,'persistent_demo',False), 'demo':bool(os.environ.get('JOURNAL_DEMO')), 'shared':shared, 'user':dict(id=user[0],name=user[1],role=user[2]) if user else None})
        elif self.path.startswith('/api/workflow'):
            try:
                with database() as connection:
                    material = re.fullmatch(r'/api/workflow/(\d+)/material/(\d+)',self.path)
                    if material:
                        workflow.authorize(user,tuple(workflow.ROLES))
                        row = connection.execute('SELECT content,mime,name FROM act_materials WHERE task=? AND id=?',
                                                 material.groups()).fetchone()
                        if not row:
                            raise workflow.WorkflowError('Файл не найден',404)
                        self.send(row[0],row[1],filename=None if row[1].startswith('image/') else quote(row[2],safe=''))
                        return
                    data = workflow.list_tasks(connection,user,review_session=bool(getattr(self,'review_users',None)))
                    if self.path == '/api/workflow':
                        if master:
                            data = workflow.master_workspace(data)
                        self.json(data)
                        return
                    match = re.fullmatch(r'/api/workflow/(\d+)/(card|act)\.(xlsx|pdf|print)',self.path)
                    if not match:
                        raise workflow.WorkflowError('Документ не найден',404)
                    task = next((item for item in data['tasks'] if item['id']==int(match[1])),None)
                    if task is None:
                        raise workflow.WorkflowError('Задание не найдено',404)
                payload = workflow.workbook_document(task,match[2],load())
                extension = match[3]
                if extension in ('pdf', 'print'):
                    payload = render_pdf(payload)
                    if extension == 'print':
                        self.json(printable_pages(payload))
                        return
                    content_type = 'application/pdf'
                else:
                    content_type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                self.send(payload,content_type,filename=f'{match[2]}-OK-{task["id"]}.{extension}')
            except workflow.WorkflowError as error:
                self.json({'error':str(error)},error.status)
            except PrintError as error:
                self.json({'error':str(error)},503)
        elif self.path == '/api/audit':
            with database() as connection:
                rows = connection.execute('SELECT at, actor, action, target FROM audit ORDER BY id DESC LIMIT 200').fetchall()
            self.json(rows)
        elif self.path == '/api/backup':
            if shared and user[2]!='admin':
                self.json({'error':'Резервная копия доступна администратору'},403)
                return
            with tempfile.TemporaryDirectory() as directory:
                backup = Path(directory) / 'journal.sqlite3'
                with closing(sqlite3.connect(backup)) as target, database() as source:
                    source.backup(target)
                self.send(backup.read_bytes(), 'application/octet-stream', filename='journal-ok.sqlite3')
        elif self.path in static:
            name, mime = static[self.path]
            self.send((ROOT / 'public' / name).read_bytes(), mime + '; charset=utf-8')
        else:
            self.json({'error': 'Страница не найдена'}, 404)

    def do_POST(self):
        self.mutate()

    def do_DELETE(self):
        self.mutate()

    def mutate(self):
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 <= size <= 32 * 1024 * 1024:
                raise ValueError('Максимальный размер файла — 32 МБ')
            if self.headers.get('Sec-Fetch-Site') == 'cross-site':
                self.json({'error': 'Запрос должен исходить из приложения журнала'}, 403)
                return
            raw = self.rfile.read(size)
            if self.path in ('/api/login','/api/logout') and self.command=='POST':
                with database() as connection:
                    if self.path=='/api/login':
                        token, error, status = workflow.authenticate(connection,json.loads(raw))
                        payload = {'error':error} if error else {'ok':True}
                        cookie = self.cookie(token,43200) if token else None
                    else:
                        workflow.logout(connection,self.headers.get('Cookie',''))
                        payload,status,cookie = {'ok':True},200,self.cookie('',0)
                self.json(payload,status,cookie)
                return
            shared, user = self.identity()
            if shared and not user:
                raise workflow.WorkflowError('Войдите под своей учётной записью',401)
            if self.command=='POST' and self.path=='/api/desk-center':
                workflow.authorize(user,tuple(workflow.ROLES))
                with database() as connection:
                    result = desk_center.center(connection,user,json.loads(raw),bool(getattr(self,'review_users',None)))
                self.json(result)
                return
            if user and user[2]=='planner' and not (self.command=='POST' and re.fullmatch(
                    r'/api/workflow/request/(?:\d+/)?(?:save|submit)', self.path)):
                raise workflow.WorkflowError('Можно оформлять только свои заявки',403)
            if self.command=='POST' and self.path in ('/api/tracker','/api/tracker/export'):
                workflow.authorize(user, ('head','engineer','inspector'))
                with database() as connection:
                    if self.path.endswith('/export'):
                        self.send(tracker.export(connection,user,json.loads(raw)),
                                  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',filename='tasks.xlsx')
                        return
                    result = tracker.change(connection,user,json.loads(raw))
                self.json(result)
                return
            actor = user[1] if user else bytes.fromhex(self.headers.get('X-Journal-Operator', '')).decode('utf-8').strip()[:120]
            if self.command == 'POST' and self.path in ('/api/workflow/labels.pdf', '/api/workflow/labels.print', '/api/workflow/labels/printed'):
                payload = json.loads(raw)
                with database() as connection:
                    if self.path.endswith('/printed'):
                        count = workflow.mark_labels_printed(connection, user, payload)
                    else:
                        selected = workflow.label_tasks(connection, user, payload)
                if self.path.endswith('/printed'):
                    self.json({'printed': count})
                else:
                    document = render_labels(selected)
                    if self.path.endswith('.print'):
                        self.json(printable_pages(document))
                    else:
                        self.send(document, 'application/pdf', filename='OK-labels-100x70.pdf')
                return
            if self.path.startswith('/api/workflow/request/') and self.command=='POST':
                route = re.fullmatch(r'/api/workflow/request/(?:(\d+)/(save|submit|accept|return)|(save|submit))',self.path)
                if route is None:
                    raise workflow.WorkflowError('Действие не найдено',404)
                request_id, action, new_action = route.groups()
                with database() as connection:
                    result = workflow.mutate_request(connection,user,action or new_action,
                                                     int(request_id) if request_id else None,json.loads(raw))
                self.json(result)
                return
            if self.path.startswith('/api/workflow/') and self.command=='POST':
                route = re.fullmatch(r'/api/workflow/(task|\d+/(?:start|return-to-queue|card|act|draft|material|route|act-review|act-submit|measure|delegate|measure-result|recheck|approve))',self.path)
                if route is None:
                    raise workflow.WorkflowError('Действие не найдено',404)
                action = route[1].split('/')
                with database() as connection:
                    result = workflow.mutate(connection,user,action[-1],int(action[0]) if len(action)>1 else None,
                                             json.loads(raw),review_session=bool(getattr(self,'review_users',None)))
                self.json(result)
                return
            if self.path == '/api/import' and self.command == 'POST':
                if shared:
                    raise workflow.WorkflowError('В общей базе сотрудники оформляют документы в программе',403)
                self.json(import_file(io.BytesIO(raw), actor))
                return
            if self.path == '/api/act-people' and self.command=='POST':
                workflow.authorize(user, ())
                with database() as connection:
                    connection.execute('BEGIN IMMEDIATE')
                    act_people.save(connection,json.loads(raw),workflow.WorkflowError)
                    workflow.audit(connection,user,'Изменены роли участников актов','Справочник')
                self.json({'ok':True})
                return
            if self.path == '/api/staff-directory' and self.command == 'POST':
                if shared:
                    workflow.authorize(user, ('engineer','head'))
                payload = json.loads(raw)
                if not isinstance(payload,dict) or any(not isinstance(payload.get(key,''),str)
                                                       for key in ('directory','name','position','department')):
                    raise ValueError('Неверные данные справочника ФИО')
                with database() as connection:
                    connection.execute('BEGIN IMMEDIATE')
                    name = staff_directory.save(connection, payload)
                    log_action(connection, actor, 'Изменение справочника ФИО', name)
                self.json({'ok': True})
                return
            if self.path == '/api/production-catalog' and self.command == 'POST':
                if shared:
                    workflow.authorize(user, ('engineer','head'))
                group, value = json.loads(raw)
                if group not in PRODUCTION_COLUMNS or not isinstance(value, str):
                    raise ValueError('Укажите справочник и значение')
                value = clean(value)
                if not value or len(value) > 4000:
                    raise ValueError('Введите значение длиной до 4000 символов')
                if group == 'operation_no':
                    if not re.fullmatch(r'[0-9]+', value):
                        raise ValueError('Введите один номер операции, например 020')
                    value = workflow.format_operation_number(value)
                with database() as connection:
                    connection.execute('BEGIN IMMEDIATE')
                    stored = connection.execute("SELECT value FROM meta WHERE key='production_catalog_additions'").fetchone()
                    additions = json.loads(stored[0]) if stored else {}
                    previous = additions.get(group, [])
                    entries = list(previous)
                    if group == 'operation_no':
                        entries = list(dict.fromkeys(part for old in previous for part in production_operation_numbers(old)))
                    if value not in entries:
                        entries.append(value)
                        log_action(connection, actor, 'Дополнение производственного справочника', value)
                    if entries != previous:
                        additions[group] = entries
                        connection.execute("INSERT OR REPLACE INTO meta VALUES ('production_catalog_additions',?)", (encode(additions),))
                self.json({'ok': True})
                return
            if self.path == '/api/dictionary' and self.command == 'POST':
                if shared: workflow.authorize(user,('engineer','head'))
                group, code, description = json.loads(raw)
                code, description = code.strip().upper(), description.strip()
                if group not in DICTIONARIES or not re.fullmatch(r'[ДП]\d+[А-ЯЁA-Z]*', code) or not description:
                    raise ValueError('Укажите код и описание из выбранного справочника')
                if code[0] != ('Д' if group == DICTIONARIES[0] else 'П'):
                    raise ValueError('Код должен соответствовать типу справочника')
                with database() as connection:
                    connection.execute('BEGIN IMMEDIATE')
                    stored = connection.execute('SELECT value FROM meta WHERE key=?', (group,)).fetchone()
                    entries = json.loads(stored[0]) if stored else {}
                    entries[code] = description
                    connection.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (group, encode(entries)))
                    log_action(connection, actor, 'Изменение справочника', code)
                self.json({'ok': True})
                return
            if self.path == '/api/export' and self.command == 'POST':
                self.send(export(json.loads(raw)), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename='journal-ok.xlsx')
                return
            match = re.fullmatch(r'/api/(records|stages)(?:/(\d+))?', self.path)
            if not match:
                self.json({'error': 'Страница не найдена'}, 404)
                return
            table, id_ = match.groups()
            if shared and table=='records':
                raise workflow.WorkflowError('Запись реестра создаётся из оформленной карты контроля',403)
            if shared and table=='stages':
                workflow.authorize(user,('engineer','head'))
            with database() as connection:
                if table=='records' and id_ and connection.execute('SELECT 1 FROM control_cards WHERE entry=?',(id_,)).fetchone():
                    raise workflow.WorkflowError('Запись связана с оформленной картой контроля',409)
                if self.command == 'DELETE':
                    result = connection.execute(f'DELETE FROM {table} WHERE id=?', (id_,))
                else:
                    row = json.loads(raw)
                    length = 62 if table == 'records' else len(PDM)
                    if not isinstance(row, list) or len(row) != length or any(type(v) not in (str, int, float) for v in row):
                        raise ValueError('Неверные данные формы')
                    if table == 'records' and (not date(row[1]) or not str(row[2]).strip()):
                        raise ValueError('Укажите дату и наименование ТМЦ')
                    if table == 'stages' and not str(row[0]).strip():
                        raise ValueError('Укажите номер акта')
                    if id_:
                        result = connection.execute(f'UPDATE {table} SET data=? WHERE id=?', (encode(row), id_))
                    else:
                        result = connection.execute(f'INSERT INTO {table}(data) VALUES (?)', (encode(row),))
                if not result.rowcount:
                    self.json({'error': 'Запись не найдена'}, 404)
                    return
                label = 'Запись ОК' if table == 'records' else 'Этап PDM'
                action = 'Удаление' if self.command == 'DELETE' else 'Изменение' if id_ else 'Создание'
                log_action(connection, actor, action, f'{label} № {id_ or result.lastrowid}')
            self.json({'ok': True})
        except workflow.WorkflowError as error:
            self.json({'error':str(error)},error.status)
        except PrintError as error:
            self.json({'error':str(error)},503)
        except (ValueError, KeyError, TypeError, IndexError, ParseError, EOFError, zipfile.BadZipFile, openpyxl.utils.exceptions.InvalidFileException) as error:
            self.json({'error': str(error)}, 400)


def initialize(source_path=None):
    DB.parent.mkdir(parents=True, exist_ok=True)
    with database() as connection:
        connection.executescript('''
            CREATE TABLE IF NOT EXISTS audit(
                id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS stages(id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
        ''')
        connection.executescript(workflow.SCHEMA)
        connection.executescript(tracker.SCHEMA)
        connection.executescript(desk_center.SCHEMA)
        staff_directory.initialize(connection)
        workflow.migrate_deputy(connection)
        if not connection.execute("SELECT 1 FROM meta WHERE key='parallel_control_011'").fetchone():
            for task,raw in connection.execute("""SELECT r.task,r.data FROM act_routes r
                    JOIN control_acts a ON a.task=r.task WHERE a.status='open'""").fetchall():
                workflow.advance_after_measures(connection,task,json.loads(raw))
            connection.execute("INSERT INTO meta VALUES ('parallel_control_011','true')")
        initialized = connection.execute("SELECT 1 FROM meta WHERE key='headers'").fetchone()
    if not initialized:
        if source_path:
            with open(source_path,'rb') as source:
                print(import_file(source),flush=True)
        else:
            headers = json.loads((workflow.FORMS/'journal-headers.json').read_text(encoding='utf-8'))
            with database() as connection:
                connection.execute("INSERT OR IGNORE INTO meta VALUES ('headers',?)",(encode(headers+EXTRA),))
    return True


def import_review_examples(paths):
    if paths and len(paths)!=2:
        raise ValueError('Для примеров требуются книга журнала и книга замечаний.')
    if not paths:
        with database() as connection:
            if connection.execute('SELECT 1 FROM records LIMIT 1').fetchone():
                return False
        # The installed launcher may predate automatic seeding. Its Git cache
        # already contains the exact revision selected for the review window.
        revision = os.environ.get('JOURNAL_REVIEW','')
        repo = DB.resolve().parent.parent/'repo.git'
        if not (re.fullmatch(r'[0-9a-f]{12,40}',revision) and (repo/'HEAD').is_file()):
            return False
        print('Рабочих записей нет. Извлекаю примеры из уже скачанной версии…',flush=True)
        paths = []
        for name in ('Журнал ОК ТМЦ.xlsx','Замечания по производству. Качество производства.xlsx'):
            target = DB.parent/name
            with target.open('wb') as stream:
                subprocess.run(['git','--git-dir',str(repo),'show',f'{revision}:reference/{name}'],
                               stdout=stream,check=True,timeout=60)
            paths.append(target)
    print('Загружаю журнал и замечания во временную базу…',flush=True)
    for path in paths:
        with open(path,'rb') as source:
            print(import_file(source),flush=True)
    return True


def create_review_users(connection, password):
    logins = []
    engineer = connection.execute("""
        SELECT name,position,department FROM staff_directory
        WHERE directory='otk' AND position='Ведущий инженер ОТК' ORDER BY name LIMIT 1
    """).fetchone()
    staff = {
        'design': ('Орлова Марина Сергеевна','Инженер-конструктор','ОИиР'),
        'design-ko': ('Лебедев Антон Игоревич','Инженер-конструктор','КО'),
        'deputy': ('Кузнецов Сергей Юрьевич','Зам. начальника управления по производству','АУП МПГ'),
        'designlead': ('Гончаров Александр Александрович','Главный конструктор',''),
        'project': ('Опекунов Александр Игоревич','Менеджер проекта ЗРА','ЗРА'),
        'production': ('Щукин Владимир Леонидович','Мастер участка',''),
        'shop': ('Соколов Илья Викторович','Начальник цеха','КиГО'),
        'head': ('Акулкин Сергей Михайлович','Начальник ОТК','ОТК'),
        'engineer': engineer or ('Проверка — Инженер ОТК','Инженер ОТК','ОТК'),
        'executor': ('Морозов Андрей Ильич','Мастер участка','Механический цех'),
    }
    inspectors = [name for name,position in connection.execute(
        "SELECT name,position FROM staff_directory WHERE directory='otk' ORDER BY id")
        if workflow.inspector_position(position)]
    for role,label in workflow.ROLES.items():
        if role not in ('tech','techlead'):
            name = staff[role][0] if role in staff else 'Проверка — '+label
            if role == 'planner':
                name = 'Малкина Оксана Викторовна'
            if role == 'inspector' and inspectors:
                name = inspectors[0]
            workflow.create_user(connection,'review-'+role,name,role,password)
            logins.append('review-'+role)
    workflow.create_user(connection,'review-design-ko',staff['design-ko'][0],'design',password)
    logins.append('review-design-ko')
    for role,name,direction in [
            ('tech','Смирнов Алексей Викторович','КиГО'),
            ('tech','Крылова Елена Андреевна','ЗРА'),
            ('techlead','Кучинский Игорь Александрович','КиГО'),
            ('techlead','Буфетов Дмитрий Леонидович','ЗРА')]:
        login = 'review-'+role+('-zra' if direction=='ЗРА' else '')
        position = 'Главный технолог' if role=='techlead' else 'Инженер-технолог'
        workflow.create_user(connection,login,name,role,password)
        person = connection.execute('SELECT id FROM employees WHERE login=?',(login,)).fetchone()[0]
        act_people.save(connection,dict(rows=[dict(id=person,roles=[role],position=position,
                        department='ОГТ / ГТРиПП',techDirection=direction)]),workflow.WorkflowError)
        logins.append(login)
    ids = {login:i for i,login in connection.execute("SELECT id,login FROM employees")}
    links = []
    for suffix in ('','-zra'):
        links.append(dict(id=ids['review-tech'+suffix],roles=['tech','executor'],
                          manager=ids['review-techlead'+suffix]))
    for login,(_,position,department) in staff.items():
        role = 'design' if login=='design-ko' else login
        links.append(dict(id=ids['review-'+login],roles=[role] if role in ('designlead','deputy','shop','head','production','project') else sorted({role,'executor'}),
                          position=position,department=department,
                          manager=ids['review-designlead'] if role=='design' else None))
    act_people.save(connection,dict(rows=links),workflow.WorkflowError)
    for index,name in enumerate(inspectors[1:],2):
        login = f'review-inspector-{index}'
        workflow.create_user(connection,login,name,'inspector',password)
        logins.append(login)
    return logins


def seed_example_tasks():
    with database() as connection:
        roles = {login.removeprefix('review-'):(id_,name,role) for login,id_,name,role in connection.execute(
            "SELECT login,id,name,role FROM employees WHERE login LIKE 'review-%'")}
    if not {'planner','inspector','engineer','executor','head',*workflow.act_route.ROLES} <= roles.keys():
        return

    with database() as connection:
        for key,code,label in [('Код причины НП','П120','Ошибка технологии'),
                               ('Код причины НП','П101','Неисправность оснастки или режущего инструмента'),
                               ('Код дефекта НП','Д2Л','Отклонение линейного размера'),
                               ('Код дефекта НП','Д1','Отклонение от шероховатости')]:
            old = connection.execute('SELECT value FROM meta WHERE key=?',(key,)).fetchone()
            entries = json.loads(old[0]) if old else {}
            entries.setdefault(code,label)
            connection.execute('INSERT OR REPLACE INTO meta VALUES (?,?)',(key,encode(entries)))
    issues = [dict(serial='1',description='Шероховатость превышает требование КД',defect='Д1')]

    def action(role, operation, task, data):
        with database() as connection:
            return workflow.mutate(connection,roles[role],operation,task,data)

    today = workflow.local_day()
    due = (today + dt.timedelta(days=7)).isoformat()
    overdue = (today - dt.timedelta(days=1)).isoformat()

    def example_request(items, deadline=due, accept=False):
        with database() as connection:
            request_id = workflow.mutate_request(connection,roles['planner'],'submit',None,
                {'due':deadline,'items':items,'note':'Учебная заявка'})['id']
        if accept:
            with database() as connection:
                workflow.mutate_request(connection,roles['engineer'],'accept',request_id,{})
        with database() as connection:
            return [item_id for (item_id,) in connection.execute(
                'SELECT id FROM control_request_items WHERE request=? ORDER BY id',(request_id,))]

    def task(product, mtp, deadline=due):
        position = dict(product=product,mtp=mtp,quantity=10,area='Учебный участок',
                        operation='Токарная обработка',operation_no='25',control_no='30',standard='Учебная карта контроля')
        [item] = example_request([position],deadline,accept=True)
        return action('engineer','task',None,dict(item=item,assignee=roles['inspector'][0],
                      due=deadline,check_quantity=5,
                      instructions='Проверить размер и шероховатость'))['id']

    def card(task_id, np):
        action('inspector','card',task_id,dict(date=today.isoformat(),checked=5,np=np,
               description='Шероховатость превышает требование КД' if np else '',
               measurements=[dict(operation_no='25',parameter='Ra не более 0,4',tool='Профилометр',
                                  first='№ 1',first_value='0,64' if np else '0,32')]))

    late_task = task('Фланец приварной DN200','УЧ-01',overdue)
    current_task = task('Корпус дискового затвора DN400','УЧ-06',today.isoformat())
    card(task('Пример · Изделие соответствует','УЧ-02'),0)
    card(task('Пример · Требуется акт ОК','УЧ-03'),2)
    open_act = task('Пример · Согласование акта','УЧ-04')
    card(open_act,1)
    action('engineer','act',open_act,{'direction':'КиГО'})
    action('engineer','route',open_act,dict(target='head',version=0,issues=issues))
    ready = task('Пример · Акт готов к утверждению','УЧ-07')
    card(ready,1)
    def sample_route(task_id, direction, *, for_tech=False, for_execution=False, for_analysis=False, stop_at=None, rows=issues):
        tech = 'tech-zra' if direction=='ЗРА' else 'tech'
        lead = 'techlead-zra' if direction=='ЗРА' else 'techlead'
        number = action('engineer','act',task_id,dict(direction=direction))['number']
        decision = dict(decision='Брак')
        if for_execution or for_analysis or stop_at:
            decision = dict(decision='Доработать',note='В технологической карте не указана периодичность проверки износа пластины.')
            decision['plan'] = [dict(category=key,description=description,owner=roles['executor'][0],due=limit)
                for key,description,limit in [('correction','Заменить пластину и доработать деталь',overdue),
                                              ('corrective','Установить периодичность проверки износа',due)]]
        for version, (role, target, values) in enumerate([
                ('engineer','head',dict(issues=rows)), ('head','facts',{}), ('production','tech',dict(technologist=roles[tech][0],facts='При чистовом точении обнаружен износ режущей пластины.')),
                (tech,'techlead',decision), (lead,'design',dict(designer=roles['design'][0])), ('design','designlead',decision),
                ('designlead','agree',{}), ('project' if direction=='ЗРА' else 'shop','deputy',dict(deputy=roles['deputy'][0])),
                ('deputy','analysis',{}), ('engineer','final',dict(issue_causes=['П120']))]):
            action(role,'route',task_id,dict(target=target, version=version, **values))
            if target==stop_at:
                break
            if (for_execution or for_analysis or stop_at) and target=='design':
                action('design','route',task_id,dict(target='designlead',version=5,**dict(decision,plan=[],note='Припуск позволяет выполнить чистовую обработку по чертежу.')))
                action('designlead','route',task_id,dict(target='estimate',version=6))
                if stop_at=='estimate':
                    break
                action('shop','route',task_id,dict(target='deputy',version=7,deputy=roles['deputy'][0],
                    estimates=[dict(issue=i,measure=j,resources='Станок',term=due) for i in range(len(rows)) for j in range(2)]))
                action('deputy','route',task_id,dict(target='analysis',version=8))
                if for_execution:
                    action('engineer','route',task_id,dict(target='work',version=9,issue_causes=['П120']))
                break
            if for_tech and target == 'tech':
                break
        return number

    sample_route(ready,'ЗРА')
    approved = task('Пример · Акт утверждён','УЧ-05')
    card(approved,1)
    number = sample_route(approved,'КиГО')
    action('head','route',approved,dict(target='done',version=10))
    with database() as connection:
        historical = connection.execute("""
            SELECT data FROM records WHERE json_extract(data,'$[20]') > 0 AND
                NOT EXISTS (SELECT 1 FROM control_cards WHERE entry=records.id)
            ORDER BY id DESC
        """).fetchall()
    history = None
    samples = []
    for (raw,) in historical:
        row = json.loads(raw)
        key = (row[2],row[4],row[12],row[13])
        if row[2] and row[12] and any(row[32:43]) and key != history:
            operation_no = next(iter(production_operation_numbers(row[13])), '')
            control_no = next(iter(workflow.control_operation_numbers(str(clean(row[14])))), '015')
            designation = str(row[4]).strip()
            samples.append(dict(product=str(row[2]),designation=designation,operation=str(row[12]),
                                operation_no=operation_no,control_no=control_no,
                                standard=f'Учебный пример · КД {designation}' if designation else 'Учебная карта контроля',
                                area=str(row[17]),quantity=10))
            if len(samples)==2:
                break
            history = key
    if samples:
        example_request(samples)
    first_queued = task('Крышка DN400 с наплавкой','УЧ-08')
    newest_task = task('Переход приварной DN250','УЧ-09',today.isoformat())
    tech_task = task('Пример · Определение мер','УЧ-10')
    card(tech_task,1)
    sample_route(tech_task,'КиГО',for_tech=True)
    execution = task('Пример · Выдача задания на повторный контроль','УЧ-11')
    card(execution,1)
    sample_route(execution,'КиГО',for_execution=True)
    with database() as connection:
        measures = next(t['act']['measures'] for t in workflow.list_tasks(connection,roles['engineer'])['tasks'] if t['id']==execution)
    results = {
        'correction': dict(result='Выполнена замена режущей пластины и повторная чистовая обработка поверхности изделия № 1 согласно требованиям КД.',
                           delay=f'Сменную режущую пластину получили {today:%d.%m.%Y}.'),
        'corrective': dict(result='Установлена проверка износа режущей пластины перед началом смены и после каждых 10 деталей. Порядок доведён до исполнителей.'),
    }
    for measure in measures:
        action('executor','measure-result',execution,dict(measure=measure['id'],**results[measure['category']]))
    issued = task('Пример · Крышка корпуса DN200','УЧ-12')
    card(issued,1)
    action('engineer','act',issued,dict(direction='КиГО'))
    multi = task('Пример · Анализ решений · Два изделия','УЧ-13')
    action('inspector','card',multi,dict(date=today.isoformat(),checked=5,np=2,
           description='Шероховатость на изделиях 1 и 2, превышение диаметра на изделии 1',
           measurements=[dict(parameter='Ra не более 0,4',tool='Профилометр',first='№ 1',first_value='0,64',
                              last='№ 2',last_value='0,56'),
                         dict(parameter='Диаметр 50 ± 0,1 мм',tool='Микрометр',first='№ 1',first_value='50,18')]))
    sample_route(multi,'КиГО',for_analysis=True,rows=[
        dict(serial='1',description='Шероховатость Ra 0,64 при норме до 0,4',defect='Д1'),
        dict(serial='1',description='Диаметр 50,18 мм при допуске 50 ± 0,1 мм',defect='Д2Л'),
        dict(serial='2',description='Шероховатость Ra 0,56 при норме до 0,4',defect='Д1')])
    single = task('Пример · Анализ решений · Одно изделие','УЧ-14')
    card(single,1)
    sample_route(single,'КиГО',for_analysis=True)
    for direction,code in [('КиГО','УЧ-15'),('ЗРА','УЧ-16')]:
        example = task('Пример · Выбор технолога · '+direction,code)
        card(example,1)
        action('engineer','act',example,dict(direction=direction))
        action('engineer','route',example,dict(version=0,target='head',issues=issues))
        action('head','route',example,dict(version=1,target='facts',note='Согласовано'))
    for step,code,title in [('techlead','УЧ-17','Выбор конструктора'),('estimate','УЧ-18','Оценка доработки по НП')]:
        example = task('Пример · '+title,code)
        card(example,1)
        rows = issues if step=='techlead' else issues+[dict(serial='1',description='Превышение диаметра',defect='Д2Л')]
        sample_route(example,'КиГО',stop_at=step,rows=rows)
    work = task('Пример · Выполнение мер','УЧ-19')
    card(work,1)
    sample_route(work,'КиГО',for_execution=True)
    action('inspector','start',current_task,{})
    with database() as connection:
        earlier = (today - dt.timedelta(days=2)).isoformat()
        connection.executemany('UPDATE control_tasks SET created_at=? WHERE id=?',[
            (earlier+' 11:35:00',first_queued),
            (earlier+' 12:07:00',late_task),
            (earlier+' 12:19:00',newest_task),
        ])
        connection.executemany('INSERT INTO stages(data) VALUES (?)', [
            (encode([number, 'Учебный акт ОК', today.isoformat()+'T09:00', today.isoformat()+'T10:00',
                     '', 'Учебный пример', 'На согласование', 'На согласовании', roles['engineer'][1], 0, 60, 0]),),
            (encode([number, 'Учебный акт ОК', today.isoformat()+'T10:00', today.isoformat()+'T10:30',
                     '', 'Учебный пример', 'Утвердить акт', 'Утверждён', roles['head'][1], 0, 30, 0]),),
        ])


if __name__ == '__main__':
    if sys.argv[1:2]==['--review-accounts']:
        if not (os.environ.get('JOURNAL_REVIEW') and DB.resolve().parent.name.startswith('review-')):
            raise SystemExit('Пробные сотрудники создаются только в папке временной базы проверки.')
        initialize()
        try:
            examples = import_review_examples(sys.argv[2:])
        except (OSError,ValueError,subprocess.SubprocessError) as error:
            raise SystemExit(f'Не удалось подготовить примеры: {error}') from error
        with database() as connection:
            if workflow.enabled(connection):
                # Keep the test administrator distinct from employees in the original database.
                admin_login = 'review-admin-'+secrets.token_hex(6)
                workflow.create_user(connection,admin_login,'Проверка — Администратор','admin',secrets.token_urlsafe(24))
            else:
                create_review_users(connection,secrets.token_urlsafe(24))
                admin_login = 'review-admin'
        if examples:
            seed_example_tasks()
        DB.with_name('review-window.json').write_text(encode(dict(
            revision=os.environ['JOURNAL_REVIEW'],login=admin_login,db=str(DB.resolve()))),encoding='utf-8')
        print('Автоматический вход администратором. Сотрудника можно сменить в шапке окна.')
    elif len(sys.argv)>1 and sys.argv[1]=='--add-user':
        import argparse
        import getpass

        parser = argparse.ArgumentParser(description='Создание учётной записи в общей базе')
        parser.add_argument('--add-user', metavar='LOGIN', required=True)
        parser.add_argument('--name', required=True)
        parser.add_argument('--role', choices=workflow.ROLES, required=True)
        args = parser.parse_args()
        password = getpass.getpass('Пароль: ')
        if password != getpass.getpass('Повторите пароль: '):
            raise SystemExit('Пароли не совпадают')
        initialize()
        try:
            with database() as connection:
                connection.execute('BEGIN IMMEDIATE')
                workflow.create_user(connection,args.add_user.lower(),args.name,args.role,password)
        except (workflow.WorkflowError,sqlite3.IntegrityError) as error:
            raise SystemExit(str(error)) from error
        print('Учётная запись создана')
    else:
        initialize(sys.argv[1] if len(sys.argv)>1 else None)
        with ThreadingHTTPServer(('0.0.0.0',int(os.environ.get('JOURNAL_PORT','3000'))),Handler) as http:
            http.serve_forever()
