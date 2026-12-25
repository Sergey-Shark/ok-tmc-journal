"""Operational-control documents and role-based transitions."""
import base64
import datetime as dt
import hashlib
import hmac
import io
import json
import re
import secrets
import textwrap
from copy import deepcopy
from http.cookies import SimpleCookie
from itertools import groupby
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import act_people
import act_route
import openpyxl
from openpyxl.drawing.image import Image
from openpyxl.utils import get_column_letter

FORMS = Path(__file__).resolve().parent / 'forms'
ROLES = {**act_route.ROLES, 'planner': 'Главный специалист УМТСиК', 'inspector': 'Контролёр ОТК', 'engineer': 'Инженер ОТК',
         'executor': 'Исполнитель мер', 'head': 'Начальник ОТК', 'admin': 'Администратор'}
TASK_FIELDS = {'product': 'Наименование ТМЦ', 'drawing': 'Наименование по КД', 'designation': 'Обозначение ТМЦ',
               'mtp': '№ МТП', 'operation': 'Производственная операция', 'operation_no': '№ производственной операции',
               'control_no': '№ контрольной операции', 'area': 'Участок', 'lot': 'Производственная партия',
               'serial': '№ изделия / серия', 'melt': '№ плавки / партии', 'material': 'Материал',
               'kis': 'Код КИС', 'purpose': 'Назначение', 'project': 'Проект применения',
               'direction': 'Направление производства', 'standard': 'НД на контроль', 'supplier': 'Поставщик',
               'instructions': 'Что проверить'}
MEASUREMENT_FIELDS = ('operation_no', 'parameter', 'tool', 'first', 'first_value',
                      'middle', 'middle_value', 'last', 'last_value', 'np_parts', 'np_decisions', 'note')
ACT_RECIPIENTS = {'facts':('technologist','tech'), 'techlead':('designer','design'),
                  'estimate':('deputy','deputy'), 'agree':('deputy','deputy')}
DECISIONS = ('Допустить','Доработать','Брак')
CONTROL_OPERATION_NUMBER = re.compile(r'[0-9]+(?:\.[0-9]+)*')
SCHEMA = act_people.SCHEMA + """
CREATE TABLE IF NOT EXISTS employees(
 id INTEGER PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL,
 salt TEXT NOT NULL, secret TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS directory_task_assignees(
 directory_id INTEGER PRIMARY KEY REFERENCES staff_directory(id),
 employee_id INTEGER NOT NULL UNIQUE REFERENCES employees(id));
CREATE TABLE IF NOT EXISTS sessions(
 token TEXT PRIMARY KEY, employee INTEGER NOT NULL REFERENCES employees(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS desk_logins(
 employee INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
 current_at INTEGER NOT NULL, previous_at INTEGER);
CREATE TABLE IF NOT EXISTS login_attempts(
 login TEXT PRIMARY KEY, attempts INTEGER NOT NULL, reset_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS control_tasks(
 id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 created_by INTEGER NOT NULL REFERENCES employees(id), assignee INTEGER NOT NULL REFERENCES employees(id),
 due TEXT NOT NULL, quantity INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS control_work_in_progress(
 assignee INTEGER PRIMARY KEY REFERENCES employees(id),
 task INTEGER NOT NULL UNIQUE REFERENCES control_tasks(id),
 started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS control_requests(
 id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 created_by INTEGER NOT NULL REFERENCES employees(id), due TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('draft','submitted','returned','accepted')),
 note TEXT NOT NULL, review_note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS control_request_items(
 id INTEGER PRIMARY KEY AUTOINCREMENT, request INTEGER NOT NULL REFERENCES control_requests(id),
 quantity INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS control_request_items_by_request ON control_request_items(request);
CREATE TABLE IF NOT EXISTS control_request_tasks(
 task INTEGER PRIMARY KEY REFERENCES control_tasks(id), item INTEGER NOT NULL REFERENCES control_request_items(id),
 check_quantity INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS control_request_tasks_by_item ON control_request_tasks(item);
CREATE TABLE IF NOT EXISTS control_cards(
 task INTEGER PRIMARY KEY REFERENCES control_tasks(id), author INTEGER NOT NULL REFERENCES employees(id),
 entry INTEGER NOT NULL UNIQUE REFERENCES records(id), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS control_label_prints(
 task INTEGER PRIMARY KEY REFERENCES control_cards(task),
 printed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 printed_by INTEGER NOT NULL REFERENCES employees(id));
CREATE TABLE IF NOT EXISTS control_acts(
 task INTEGER PRIMARY KEY REFERENCES control_cards(task), number TEXT NOT NULL UNIQUE,
 issued TEXT NOT NULL, author INTEGER NOT NULL REFERENCES employees(id), status TEXT NOT NULL,
 decision TEXT NOT NULL DEFAULT '', recheck TEXT NOT NULL DEFAULT '', approved_by INTEGER REFERENCES employees(id));
CREATE TABLE IF NOT EXISTS act_routes(
 task INTEGER PRIMARY KEY REFERENCES control_acts(task) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_rechecks(
 task INTEGER PRIMARY KEY REFERENCES control_tasks(id), parent INTEGER NOT NULL REFERENCES act_routes(task),
 issues TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_materials(
 id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES act_routes(task) ON DELETE CASCADE,
 author INTEGER NOT NULL REFERENCES employees(id), name TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS act_drafts(
 task INTEGER NOT NULL REFERENCES act_routes(task) ON DELETE CASCADE, author INTEGER NOT NULL REFERENCES employees(id),
 data TEXT NOT NULL, PRIMARY KEY(task,author));
CREATE TABLE IF NOT EXISTS control_measures(
 id INTEGER PRIMARY KEY AUTOINCREMENT, task INTEGER NOT NULL REFERENCES control_acts(task),
 assignee INTEGER NOT NULL REFERENCES employees(id), kind TEXT NOT NULL, cause TEXT NOT NULL,
 description TEXT NOT NULL, due TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', completed TEXT,
 defect TEXT NOT NULL DEFAULT '');
"""


class WorkflowError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def json_text(value):
    return json.dumps(value, ensure_ascii=False)


def now():
    return int(dt.datetime.now(dt.timezone.utc).timestamp())


def local_day():
    try:
        return dt.datetime.now(ZoneInfo('Europe/Moscow')).date()
    except ZoneInfoNotFoundError:
        return dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date()


def secret(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), 310000).hex()


DEPUTY_POSITION = 'Заместитель начальника ОТК'


def otk_position(db, name):
    row = db.execute("SELECT position FROM staff_directory WHERE directory='otk' AND name_key=?",
                     (employee_name_key(name),)).fetchone()
    return row[0].strip() if row else ''


def deputy_account(db, name):
    # The editable directory alone must never grant management permissions.
    from staff_directory import SEED
    key = employee_name_key(name)
    return (any(employee_name_key(n)==key and p==DEPUTY_POSITION
                for n,p,_ in json.loads(SEED.read_text(encoding='utf-8'))['otk'])
            and otk_position(db,name)==DEPUTY_POSITION
            and sum(employee_name_key(n)==key for n, in db.execute(
                "SELECT name FROM employees WHERE secret<>''"))==1)


def promote_deputy(db, uid):
    db.execute("UPDATE employees SET role='head' WHERE id=?", (uid,))
    row = db.execute('SELECT profile FROM act_people WHERE person=?',(uid,)).fetchone()
    if row:
        profile = json.loads(row[0])
        profile['roles'] = sorted((set(profile['roles']) - {'engineer'}) | {'head'})
        db.execute('UPDATE act_people SET profile=? WHERE person=?',(json_text(profile),uid))


def migrate_deputy(db):
    if db.execute("SELECT 1 FROM meta WHERE key='otk_deputy_13'").fetchone():
        return
    for uid,name in db.execute("SELECT id,name FROM employees WHERE role='engineer' AND secret<>''").fetchall():
        if deputy_account(db,name):
            promote_deputy(db,uid)
    db.execute("INSERT INTO meta VALUES ('otk_deputy_13','true')")


def create_user(connection, login, name, role, password):
    if not re.fullmatch(r'[a-z0-9._-]{3,48}', login) or not name.strip() or len(name) > 160 or role not in ROLES:
        raise WorkflowError('Укажите логин латиницей (от 3 символов), ФИО и роль из списка')
    if not 12 <= len(password) <= 256:
        raise WorkflowError('Пароль должен содержать от 12 до 256 символов')
    salt = secrets.token_hex(16)
    pending = [id_ for id_,staff_name in connection.execute('''
        SELECT e.id,e.name FROM employees e JOIN directory_task_assignees d ON d.employee_id=e.id
        WHERE e.role=? AND e.secret=''
    ''',(role,)) if employee_name_key(staff_name)==employee_name_key(name)]
    if len(pending)>1:
        raise WorkflowError('В справочнике несколько сотрудников с этим ФИО',409)
    if pending:
        connection.execute('UPDATE employees SET login=?,name=?,salt=?,secret=? WHERE id=?',
                           (login,name.strip(),salt,secret(password,salt),pending[0]))
        employee_id = pending[0]
    else:
        employee_id = connection.execute('INSERT INTO employees(login,name,role,salt,secret) VALUES (?,?,?,?,?)',
                       (login, name.strip(), role, salt, secret(password, salt))).lastrowid
    if role!='planner':
        act_people.link_profile(connection,employee_id,name)
        if role in ('engineer','head') and deputy_account(connection,name):
            promote_deputy(connection,employee_id)


def employee_name_key(name):
    return ' '.join(name.split()).casefold()


def enabled(connection):
    return connection.execute("SELECT 1 FROM employees WHERE secret<>'' LIMIT 1").fetchone() is not None


def signed_in(connection, cookie):
    jar = SimpleCookie()
    jar.load(cookie)
    token = jar.get('ok_session')
    if token is None:
        return None
    return connection.execute('''
        SELECT e.id,e.name,e.role FROM sessions s JOIN employees e ON e.id=s.employee
        WHERE s.token=? AND s.expires>? AND e.secret<>''
    ''', (token_digest(token.value), now())).fetchone()


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def record_desk_login(connection, employee):
    connection.execute('''
        INSERT INTO desk_logins(employee,current_at)
        SELECT id,? FROM employees WHERE id=? AND role IN ('head','admin')
        ON CONFLICT(employee) DO UPDATE SET previous_at=current_at,current_at=excluded.current_at
    ''', (now(),employee))


def authenticate(connection, data):
    if not isinstance(data, dict):
        raise WorkflowError('Укажите логин и пароль')
    login = text(data, 'login', 48).lower()
    password = text(data, 'password', 256, trim=False)
    timestamp = now()
    connection.execute('BEGIN IMMEDIATE')
    connection.execute('DELETE FROM login_attempts WHERE reset_at<=?', (timestamp,))
    attempts = connection.execute('SELECT attempts FROM login_attempts WHERE login=?', (login,)).fetchone()
    if attempts and attempts[0] >= 10:
        return '', 'Слишком много попыток. Попробуйте через 10 минут.', 429
    row = connection.execute("SELECT id,salt,secret FROM employees WHERE login=? AND secret<>''", (login,)).fetchone()
    key = secret(password, row[1] if row else '0' * 32)
    if row is None or not hmac.compare_digest(key, row[2]):
        connection.execute('''
            INSERT INTO login_attempts VALUES (?,1,?)
            ON CONFLICT(login) DO UPDATE SET attempts=attempts+1
        ''', (login, timestamp+600))
        return '', 'Неверный логин или пароль', 401
    connection.execute('DELETE FROM login_attempts WHERE login=?', (login,))
    connection.execute('DELETE FROM sessions WHERE expires<=?', (timestamp,))
    raw_token = secrets.token_urlsafe(32)
    connection.execute('INSERT INTO sessions VALUES (?,?,?)',
                       (token_digest(raw_token), row[0], timestamp+43200))
    record_desk_login(connection,row[0])
    return raw_token, '', 200


def logout(connection, cookie):
    jar = SimpleCookie()
    jar.load(cookie)
    if token := jar.get('ok_session'):
        connection.execute('DELETE FROM sessions WHERE token=?', (token_digest(token.value),))


def text(data, field, limit=500, required=False, trim=True):
    value = data.get(field, '')
    if not isinstance(value, str) or len(value) > limit:
        raise WorkflowError(f'Некорректное значение поля «{field}»')
    value = value.strip() if trim else value
    if required and not value:
        raise WorkflowError(f'Заполните поле «{TASK_FIELDS.get(field, field)}»')
    return value


def positive(data, key, minimum=1):
    val = data.get(key)
    if type(val) is not int or not minimum <= val <= 1000000000:
        raise WorkflowError(f'Некорректное число в поле «{key}»')
    return val


def iso_date(data, key):
    raw = text(data, key, 10, True)
    try:
        day = dt.date.fromisoformat(raw)
    except ValueError as error:
        raise WorkflowError(f'Укажите дату в поле «{key}»') from error
    if day.isoformat() != raw:
        raise WorkflowError(f'Укажите дату в поле «{key}»')
    return raw


def authorize(user, roles, owner=None):
    if user is None:
        raise WorkflowError('Войдите под своей учётной записью', 401)
    if user[2] == 'admin' or user[2] in roles or user[0] == owner:
        return
    raise WorkflowError('Для этого действия у вашей учётной записи нет прав', 403)


def employee(connection, user_id, roles=()):
    row = connection.execute("SELECT id,name,role FROM employees WHERE id=? AND secret<>''", (user_id,)).fetchone()
    if row is None or (roles and row[2] not in roles):
        raise WorkflowError('Выберите сотрудника с нужной ролью')
    return row


def audit(connection, user, action, target):
    connection.execute('INSERT INTO audit(actor,action,target) VALUES (?,?,?)', (user[1], action, target))


ACT_REVIEWED = 'Начато определение мер по акту ОК'
ACT_SUBMITTED = 'Акт ОК передан на утверждение'


def next_workday(start):
    """Russian five-day week, fixed holidays and 2026 days off in lieu."""
    day = dt.date.fromisoformat(start)
    holidays = {(1,i) for i in range(1,9)} | {(2,23),(3,8),(5,1),(5,9),(6,12),(11,4)}
    transfers = {'2026-01-09','2026-03-09','2026-05-11','2026-12-31'}
    while True:
        day += dt.timedelta(days=1)
        if day.weekday()<5 and (day.month,day.day) not in holidays and day.isoformat() not in transfers:
            return day.isoformat()


def stage_dates(route, issued):
    if route['stage']=='done':
        return
    start = issued
    if route['events']:
        stamp = dt.datetime.fromisoformat(route['events'][-1]['at'].replace('Z','+00:00'))
        moscow = dt.timezone(dt.timedelta(hours=3))
        start = (stamp.astimezone(moscow) if stamp.tzinfo else stamp).date().isoformat()
    route['received'] = start
    if route['stage'] in ('work','measures','await_actions'):
        return
    if route['stage']=='inspection' and route.get('rechecks'):
        # The engineer can override the next working day when assigning a recheck.
        route['due'] = route['rechecks'][-1]['due']
    else:
        route['due'] = next_workday(start)


def superseded_labels(routes):
    """Retire a hold only when every failed issue on that card has passed in the same act."""
    replaced = {}
    for parent,route in routes.items():
        if not route.get('rechecks'):
            continue
        initial = {(i,x['serial'].casefold(),x['defect'])
                   for i,x in enumerate(route.get('issues',[]))}
        pending = {parent:initial} if initial else {}
        for row in route['rechecks']:
            findings = row.get('findings')
            if not findings:
                continue
            passed,failed = set(),set()
            for item in findings:
                key = (item['index'],item['serial'].casefold(),item['defect'])
                (passed if item['ok'] else failed).add(key)
            for task,issues in pending.items():
                issues.difference_update(passed - failed)
                if not failed and not issues:
                    replaced.setdefault(task,row['task'])
            if failed:
                pending[row['task']] = failed
    return replaced


def list_tasks(connection, user, *, review_session=False):
    authorize(user, tuple(ROLES))
    sql = '''
        SELECT t.id,t.created_at,e.name,t.assignee,assigned.name,t.due,t.quantity,t.data,
               c.data,c.entry,ca.name,a.number,a.issued,a.status,a.decision,a.recheck,ap.name,approved.name,
               t.created_by,c.author,ri.request,rt.item,rt.check_quantity,lp.printed_at,w.started_at
        FROM control_tasks t JOIN employees e ON e.id=t.created_by
        JOIN employees assigned ON assigned.id=t.assignee
        LEFT JOIN control_cards c ON c.task=t.id LEFT JOIN employees ca ON ca.id=c.author
        LEFT JOIN control_label_prints lp ON lp.task=t.id
        LEFT JOIN control_work_in_progress w ON w.task=t.id AND w.assignee=t.assignee
        LEFT JOIN control_acts a ON a.task=t.id LEFT JOIN employees ap ON ap.id=a.author
        LEFT JOIN employees approved ON approved.id=a.approved_by
        LEFT JOIN control_request_tasks rt ON rt.task=t.id
        LEFT JOIN control_request_items ri ON ri.id=rt.item ORDER BY t.id DESC
    '''
    people = act_people.directory(connection)
    grants = act_people.assigned(people,user)
    measures = {}
    meta = {i:json.loads(raw) for i,raw in connection.execute('SELECT measure,info FROM act_measure_info')}
    for id_, task, owner, name, kind, cause, desc, due, result, completed, defect in connection.execute('''
        SELECT m.id,m.task,m.assignee,e.name,m.kind,m.cause,m.description,m.due,m.result,m.completed,m.defect
        FROM control_measures m JOIN employees e ON e.id=m.assignee ORDER BY m.id
    '''):
        measures.setdefault(task, []).append(dict(**meta.get(id_,{}),id=id_, owner=owner, name=name, kind=kind, cause=cause,
                                                  description=desc, due=due, result=result, completed=completed, defect=defect))
    routes = {key: act_route.view(json.loads(raw), user, ROLES, DECISIONS, grants, people, local_day().isoformat())
              for key, raw in connection.execute('SELECT task,data FROM act_routes')}
    for key, raw in connection.execute('SELECT task,data FROM act_drafts WHERE author=?', (user[0],)):
        routes[key]['draft'] = json.loads(raw)
    if user[2] != 'planner':
        for key, item, name, mime, measure in connection.execute(
                'SELECT task,id,name,mime,measure FROM act_materials LEFT JOIN act_measure_files ON file=id ORDER BY id'):
            routes[key].setdefault('files', []).append(dict(id=item, name=name, measure=measure, photo=mime.startswith('image/')))
    act_history = {}
    act_actions = (
        'Оформлен акт ОК', 'Назначена корректирующая мера',
        'Выполнена корректирующая мера', 'Внесён повторный контроль', 'Утверждён акт ОК',
        ACT_REVIEWED, ACT_SUBMITTED,
    )
    placeholders = ','.join('?' for _ in act_actions)
    for at, actor, action, target in connection.execute(
        f'SELECT at,actor,action,target FROM audit WHERE action IN ({placeholders}) ORDER BY id',
        act_actions,
    ):
        act_number = target.split(' · ', 1)[0]
        act_history.setdefault(act_number, []).append(dict(at=at, actor=actor, action=action))
    repeats = {tid:dict(parent=parent,number=num,issues=json.loads(rows))
               for tid,parent,num,rows in connection.execute(
                   'SELECT r.task,r.parent,a.number,r.issues FROM act_rechecks r JOIN control_acts a ON a.task=r.parent')}
    # Resolve the simulated issuer only for demo admin assignments. Keep audit and ownership intact.
    if review_session:
        for tid, parent, engineer in connection.execute("""
            SELECT r.task,r.parent,author.name FROM act_rechecks r
            JOIN control_tasks t ON t.id=r.task JOIN employees issuer ON issuer.id=t.created_by
            JOIN control_acts a ON a.task=r.parent JOIN employees author ON author.id=a.author
            WHERE issuer.role='admin' AND author.role='engineer'"""):
            repeats[tid]['review_issuer'] = engineer
            if parent in routes:
                for row in routes[parent].get('rechecks', []):
                    if row['task'] == tid:
                        row['review_issuer'] = engineer
    replaced = superseded_labels(routes)
    items = []
    for (id_, created, creator, assignee, name, due, qty, detail, card, entry, author, number, issued,
         status, decision, recheck, drafter, approver, creator_id, inspector_id,
         request_id, item_id, check_quantity, label_printed_at, started_at) in connection.execute(sql):
        if id_ in routes and status=='open':
            stage_dates(routes[id_],issued)
            if routes[id_]['stage']=='work' and any(not m['completed'] for m in measures.get(id_,[])):
                routes[id_]['owner_roles'] = [ROLES['executor']]
            if routes[id_]['stage']=='await_actions':
                routes[id_]['owners'] = list(dict.fromkeys(
                    m['name'] for m in measures.get(id_,[]) if not m['completed']))
        card = json.loads(card) if card else None
        if card and 'review_inspector' in card:
            author,inspector_id = card['review_inspector'],card['review_inspector_id']
        items.append(dict(id=id_, repeat=repeats.get(id_), created=created, creator=creator, creator_id=creator_id, assignee=assignee, assignee_name=name,
                          due=due, quantity=qty, fields=json.loads(detail), request_id=request_id, item_id=item_id,
                          started_at=started_at if not card else None,
                          check_quantity=check_quantity if check_quantity is not None else qty, label_printed_at=label_printed_at,
                          label_replaced_by=replaced.get(id_) if card and card['np'] else None,
                          card=card, entry=entry, inspector=author, inspector_id=inspector_id,
                          act=dict(route=routes.get(id_), number=number, issued=issued, status=status, decision=decision, recheck=recheck,
                                   author=drafter, approver=approver, measures=measures.get(id_, []),
                                   history=act_history.get(number, [])) if number else None))
    employees = [dict(id=i, name=n, role=r) for i,n,r in connection.execute("SELECT id,name,role FROM employees WHERE secret<>'' ORDER BY name,id")]
    requests=list_requests(connection,user,items)
    if user[2] in ('admin','head'):
        # SQLite timestamps are UTC. Keep only the latest submission after a return.
        stamps={}
        actions=('Подана заявка на контроль','Заявка принята ОТК','Заявка возвращена на уточнение',
                 'Оформлена карта результатов контроля')
        for at,action,target in connection.execute(
                'SELECT at,action,target FROM audit WHERE action IN (?,?,?,?) ORDER BY id',actions):
            stamps[target,action]=at
        for request in requests:
            target=f"Заявка № {request['id']}"
            request['submitted_at']=stamps.get((target,actions[0]))
            if request['state'] in ('accepted','returned'):
                request['reviewed_at']=stamps.get((target,actions[1 if request['state']=='accepted' else 2]))
        departments={}
        for profile in people.values():
            departments.setdefault(profile['name'],set()).add(profile['department'])
        for task in items:
            route=(task['act'] or {}).get('route')
            if route:
                units=set()
                for owner in route['owners']:
                    units.update(departments.get(owner,()))
                if len(units)==1:
                    route['owner_department']=next(iter(units))
            if task['card']:
                task['recorded_at']=stamps.get((f"ОК-КРК-{task['id']}",actions[3]))
    login = connection.execute('SELECT previous_at FROM desk_logins WHERE employee=?',(user[0],)).fetchone() if user[2] in ('admin','head') else None
    return dict(previous_login=login[0] if login else None, tasks=items, server_time=dt.datetime.now(dt.timezone.utc).isoformat(), next_workday=next_workday(local_day().isoformat()), requests=requests,
                executors=[dict(id=i,name=v['name'],department=v['department'],position=v['position'])
                           for i,v in people.items() if i>0 and 'executor' in v['roles']],
                engineers=[v['name'] for i,v in people.items() if i>0 and 'engineer' in v['roles']],
                grants=sorted(grants),employees=employees, today=local_day().isoformat(),
                user=dict(id=user[0], name=user[1], role=user[2], role_label=ROLES[user[2]],
                          shop_master=is_shop_master(people,user),
                          position=otk_position(connection,user[1]) if user[2] in ('engineer','head','inspector') else ''))


def master_workspace(data):
    requests = [item for item in data['requests'] if item['owner'] == data['user']['id']]
    owned = {item['id'] for item in requests}
    fields = ('product', 'designation', 'operation', 'operation_no', 'area', 'lot', 'serial')
    results = [dict(id=task['id'], request_id=task['request_id'], item_id=task['item_id'],
                    act=task['act'], repeat=task.get('repeat'), card=task['card'], inspector=task['inspector'], check_quantity=task['check_quantity'],
                    fields={key: task['fields'].get(key, '') for key in fields})
               for task in data['tasks'] if task['card'] and task['request_id'] in owned]
    return dict(user=data['user'], today=data['today'], employees=[], requests=requests, tasks=results)


def format_operation_number(value):
    return (value.lstrip('0') or '0').zfill(3)


def control_operation_number(value):
    if not value:
        return ''
    if not CONTROL_OPERATION_NUMBER.fullmatch(value):
        raise WorkflowError('Укажите один номер контрольной операции')
    number, dot, suffix = value.partition('.')
    return format_operation_number(number) + dot + suffix


def control_operation_numbers(value):
    return list(dict.fromkeys(control_operation_number(part) for part in re.split(r'[,;/\s]+', value or '')
                              if CONTROL_OPERATION_NUMBER.fullmatch(part)))


def label_tasks(connection, user, data):
    authorize(user, ('inspector', 'engineer', 'head'))
    ids = data.get('tasks') if isinstance(data, dict) else None
    if not isinstance(ids, list) or not ids or any(type(id_) is not int or id_ < 1 for id_ in ids):
        raise WorkflowError('Выберите карты контроля для печати ярлыков')
    by_id = {task['id']: task for task in list_tasks(connection, user)['tasks']}
    selected = []
    for id_ in dict.fromkeys(ids):
        task = by_id.get(id_)
        if not task or not task['card']:
            raise WorkflowError('Карта контроля не найдена', 404)
        authorize(user, ('engineer', 'head'), task['inspector_id'])
        if task.get('label_replaced_by'):
            raise WorkflowError(f"Ярлык ОК-КРК-{id_} перенесён в историю после контроля "
                                f"ОК-КРК-{task['label_replaced_by']}. Обновите очередь печати.",409)
        selected.append(task)
    return selected


def mark_labels_printed(connection, user, data):
    connection.execute('BEGIN IMMEDIATE')
    tasks = label_tasks(connection, user, data)
    connection.executemany('''
        INSERT INTO control_label_prints(task,printed_by) VALUES (?,?)
        ON CONFLICT(task) DO NOTHING
    ''', [(task['id'], user[0]) for task in tasks])
    return len(tasks)


def request_stage(state, positions, tasks):
    if state != 'accepted':
        return state
    if not tasks:
        return 'assigning'
    if any(not task['card'] for task in tasks):
        return 'in_progress'
    if {task['item_id'] for task in tasks} != {item['id'] for item in positions}:
        return 'assigning'
    if any(task['card']['np'] and not task.get('repeat') and (not task['act'] or task['act']['status'] != 'approved') for task in tasks):
        return 'awaiting_decision'
    return 'closed'


def list_requests(connection, user, tasks):
    positions = {}
    for id_, request_id, qty, detail in connection.execute(
            'SELECT id,request,quantity,data FROM control_request_items ORDER BY id'):
        positions.setdefault(request_id, []).append(dict(id=id_, quantity=qty, fields=json.loads(detail)))
    linked = {}
    for task in tasks:
        if task['request_id'] is not None:
            linked.setdefault(task['request_id'], []).append(task)
    result = []
    for id_, created, owner, author, due, state, note, review_note in connection.execute('''
        SELECT r.id,r.created_at,r.created_by,e.name,r.due,r.state,r.note,r.review_note
        FROM control_requests r JOIN employees e ON e.id=r.created_by ORDER BY r.id DESC
    '''):
        if state in ('draft','returned') and owner != user[0] and user[2] not in ('engineer','head','admin'):
            continue
        items = positions.get(id_, [])
        assigned = linked.get(id_, [])
        assigned_positions = {task['item_id'] for task in assigned}
        result.append(dict(id=id_, created=created, owner=owner, author=author, due=due, state=state,
                           note=note, review_note=review_note, items=items,
                           stage=request_stage(state,items,assigned),
                           task_count=len(assigned), card_count=sum(bool(task['card']) for task in assigned),
                           unassigned_count=sum(item['id'] not in assigned_positions for item in items),
                           needs_act_count=sum(bool(task['card'] and task['card']['np'] and not task.get('repeat') and not task['act'])
                                               for task in assigned)))
    return result


def is_shop_master(people, user):
    # The production account also covers shift supervisors and lab managers.
    position = people.get(user[0], {}).get('position', '')
    return user[2] == 'production' and bool(re.search(r'\bмастер\b', position, re.I))


def edit_request(connection, user, operation, request_id, data):
    if request_id is None or operation not in ('accept','return'):
        authorize(user, ('production',))
        if user[2] != 'admin' and not is_shop_master(act_people.directory(connection), user):
            raise WorkflowError('Заявку на контроль оформляет мастер участка',403)
    if request_id is None:
        state = 'draft'
    else:
        existing = connection.execute('SELECT created_by,state FROM control_requests WHERE id=?',(request_id,)).fetchone()
        if existing is None:
            raise WorkflowError('Заявка не найдена',404)
        owner, state = existing
        if operation in ('accept','return'):
            authorize(user, ('engineer','head'))
            if state != 'submitted':
                raise WorkflowError('На рассмотрение поступают только поданные заявки',409)
            accepted = operation == 'accept'
            note = '' if accepted else text(data,'review_note',3000,True)
            connection.execute('UPDATE control_requests SET state=?,review_note=? WHERE id=?',
                               ('accepted' if accepted else 'returned',note,request_id))
            audit(connection,user,'Заявка принята ОТК' if accepted else 'Заявка возвращена на уточнение',f'Заявка № {request_id}')
            return {'id':request_id}
        authorize(user, (), owner)
        if state not in ('draft','returned'):
            raise WorkflowError('Можно изменить черновик или возвращённую заявку',409)

    items = data.get('items')
    if not isinstance(items,list) or not 1 <= len(items) <= 30 or any(not isinstance(item,dict) for item in items):
        raise WorkflowError('В заявке должно быть от 1 до 30 позиций')
    positions = []
    for item in items:
        fields = {key:text(item,key,4000,key=='product') for key in TASK_FIELDS}
        if fields['operation_no']:
            if not re.fullmatch(r'[0-9]+', fields['operation_no']):
                raise WorkflowError('Укажите один номер производственной операции в каждой позиции')
            fields['operation_no'] = format_operation_number(fields['operation_no'])
        fields['control_no'] = control_operation_number(fields['control_no'])
        if not (fields['operation'] or fields['operation_no']):
            raise WorkflowError('Укажите наименование или номер операции для каждой позиции')
        positions.append((positive(item,'quantity'),json_text(fields)))
    due, note = iso_date(data,'due'), text(data,'note',3000)
    if operation == 'submit':
        state = 'submitted'
    if request_id is None:
        request_id = connection.execute(
            'INSERT INTO control_requests(created_by,due,state,note) VALUES (?,?,?,?)',
            (user[0],due,state,note)).lastrowid
    else:
        connection.execute('UPDATE control_requests SET due=?,state=?,note=? WHERE id=?',(due,state,note,request_id))
        connection.execute('DELETE FROM control_request_items WHERE request=?',(request_id,))
    connection.executemany('INSERT INTO control_request_items(request,quantity,data) VALUES (?,?,?)',
                           ((request_id,qty,fields) for qty,fields in positions))
    audit(connection,user,'Подана заявка на контроль' if operation=='submit' else 'Сохранена заявка',f'Заявка № {request_id}')
    return {'id':request_id}


def mutate_request(connection, user, operation, request_id, data):
    if not isinstance(data,dict):
        raise WorkflowError('Некорректные данные формы')
    connection.execute('BEGIN IMMEDIATE')
    return edit_request(connection,user,operation,request_id,data)


def directory_inspector(connection, directory_id):
    person = connection.execute("SELECT name,name_key FROM staff_directory WHERE directory='otk' AND id=?",
                                (directory_id,)).fetchone()
    if person is None:
        raise WorkflowError('Сотрудник не найден в справочнике ОТК',404)
    assigned = connection.execute('SELECT employee_id FROM directory_task_assignees WHERE directory_id=?',
                                  (directory_id,)).fetchone()
    if assigned:
        return assigned[0]
    name, key = person
    accounts = [id_ for id_,account_name in connection.execute("SELECT id,name FROM employees WHERE role='inspector' AND secret<>''")
                if employee_name_key(account_name)==key]
    if len(accounts)>1:
        raise WorkflowError('Выберите конкретную учётную запись контролёра',409)
    if accounts:
        return accounts[0]
    employee_id = connection.execute('''
        INSERT INTO employees(login,name,role,salt,secret) VALUES (?,?,'inspector','','')
    ''',(f':staff:{directory_id}',name)).lastrowid
    connection.execute('INSERT INTO directory_task_assignees VALUES (?,?)',(directory_id,employee_id))
    return employee_id


def create_task(connection, user, data):
    authorize(user, ('engineer','head'))
    assignee = (directory_inspector(connection,positive(data,'directory_assignee')) if 'directory_assignee' in data
                else employee(connection,positive(data,'assignee'),('inspector',))[0])
    item_id = positive(data,'item')
    position = connection.execute('SELECT request,quantity,data FROM control_request_items WHERE id=?',(item_id,)).fetchone()
    if position is None:
        raise WorkflowError('Позиция заявки не найдена',404)
    request_id, quantity, details = position
    request = next((request for request in list_tasks(connection,user)['requests'] if request['id']==request_id),None)
    if not request or request['state']!='accepted' or request['stage']=='closed':
        raise WorkflowError('Назначайте задания по принятой заявке, пока она открыта',409)
    check_quantity = positive(data,'check_quantity')
    if check_quantity > quantity:
        raise WorkflowError('Объём контроля не может превышать количество изделий в позиции')
    fields = json.loads(details)
    control_numbers = control_operation_numbers(fields.get('control_no'))
    if len(control_numbers)==1:
        fields['control_no'] = control_numbers[0]
    else:
        selected = control_operation_number(text(data,'control_no',4000))
        if control_numbers and selected not in control_numbers:
            raise WorkflowError('Выберите один номер контрольной операции из заявки')
        fields['control_no'] = selected
    if not fields.get('standard') and 'standard' in data:
        fields['standard'] = text(data,'standard',4000)
    if 'instructions' in data:
        fields['instructions'] = text(data,'instructions',4000)
    task = connection.execute('INSERT INTO control_tasks(created_by,assignee,due,quantity,data) VALUES (?,?,?,?,?)',
                              (user[0],assignee,iso_date(data,'due'),quantity,json_text(fields))).lastrowid
    connection.execute('INSERT INTO control_request_tasks(task,item,check_quantity) VALUES (?,?,?)',
                       (task,item_id,check_quantity))
    audit(connection,user,'Назначено задание ОТК',f'Задание № {task} · заявка № {request_id}')
    return task

def act_catalog(db, label):
    saved = db.execute('SELECT value FROM meta WHERE key=?',(label,)).fetchone()
    return json.loads(saved[0]) if saved else {}


def act_issues(db, rows, np, draft=False):
    if not isinstance(rows,list) or (not rows and not draft):
        raise WorkflowError('Добавьте несоответствия по каждому изделию')
    defects = act_catalog(db,'Код дефекта НП')
    issues = []
    for i, row in enumerate(rows,1):
        if not isinstance(row,dict):
            raise WorkflowError('Проверьте строку несоответствия')
        issue = dict(serial=text(row,'serial',200),description=text(row,'description',16000),
                     defect=text(row,'defect',30),cause='')
        if text(row,'cause',30):
            raise WorkflowError('Код причины указывает инженер при анализе принятых решений')
        if not draft and (not issue['serial'] or not issue['description']):
            raise WorkflowError(f'Строка {i} · укажите номер изделия и описание несоответствия')
        if (issue['defect'] or not draft) and issue['defect'] not in defects:
            raise WorkflowError(f'Строка {i} · выберите код дефекта из справочника')
        issues.append(issue)
    if not draft and len({r['serial'].lower() for r in issues}) != np:
        raise WorkflowError(f'По карте контроля укажите {np} несоответствующих изделий. Повторите номер для нескольких несоответствий одного изделия.')
    return issues


def classify_issues(db, route, codes, draft=False):
    # The event version fixes the order of the signed rows, including repeated serials.
    rows = route.get('issues',[])
    if not rows or not isinstance(codes,list) or len(codes)!=len(rows):
        raise WorkflowError('Укажите код причины для каждого несоответствия')
    catalog = act_catalog(db,'Код причины НП')
    result = []
    for i,(row,code) in enumerate(zip(rows,codes),1):
        if not isinstance(code,str) or ((code or not draft) and code not in catalog):
            raise WorkflowError(f'Изделие № {row["serial"]} · строка {i} · выберите код причины из справочника')
        result.append(dict(row,cause=code))
    return result


def issue_codes(issues, field):
    return list(dict.fromkeys(row[field] for row in issues if row[field]))


def current_issues(route):
    rows = route.get('issues',[])
    return [dict(row,index=i) for i,row in enumerate(rows)
            if 'remaining' not in route or i in route['remaining']]


def inspector_position(position):
    return 'контролер' in position.casefold().replace('ё','е').split()


def repeat_recipient(db,data):
    if 'directory_assignee' not in data:
        inspector,name,_ = employee(db,positive(data,'inspector'),('inspector',))
        return dict(inspector=inspector),name
    directory_id = positive(data,'directory_assignee')
    row = db.execute("SELECT name,position FROM staff_directory WHERE directory='otk' AND id=?",
                     (directory_id,)).fetchone()
    if not row or (row[1].strip() and not inspector_position(row[1])):
        raise WorkflowError('Выберите контролёра из справочника ОТК')
    return dict(directory_assignee=directory_id),row[0]


def assign_repeat(db,user,parent,number,route,event,data,source):
    recipient,name = repeat_recipient(db,data)
    inspector = recipient.get('inspector') or directory_inspector(db,recipient['directory_assignee'])
    due = iso_date(data,'due') if 'due' in data else next_workday(local_day().isoformat())
    issues = current_issues(route)
    if not issues:
        raise WorkflowError('Верните акт на оформление несоответствий')
    qty = len({x['serial'].lower() for x in issues})
    fields = dict(source[2],instructions=f'Повторный контроль по акту {number}. '+ ' | '.join(
        f"№ {x['serial']} · {x['defect']} · {x['description']}" for x in issues))
    item = db.execute('SELECT item FROM control_request_tasks WHERE task=?',(parent,)).fetchone()
    tid = db.execute('INSERT INTO control_tasks(created_by,assignee,due,quantity,data) VALUES (?,?,?,?,?)',
                     (user[0],inspector,due,source[1] if item else qty,json_text(fields))).lastrowid
    if item:
        db.execute('INSERT INTO control_request_tasks VALUES (?,?,?)',(tid,item[0],qty))
    db.execute('INSERT INTO act_rechecks VALUES (?,?,?)',(tid,parent,json_text(issues)))
    route.setdefault('rechecks',[]).append(dict(task=tid,assignee=name,due=due))
    event['task'] = tid
    audit(db,user,'Назначено задание ОТК',f'Задание № {tid} · повторный контроль · {number}')


def repeat_findings(issues,data):
    rows = data.get('findings')
    if not isinstance(rows,list) or len(rows)!=len(issues):
        raise WorkflowError('Проверьте каждое несоответствие из акта')
    result = []
    for issue,row in zip(issues,rows):
        if not isinstance(row,dict) or type(row.get('ok')) is not bool or not text(row,'fact',1000):
            raise WorkflowError('Укажите факт и заключение по каждому НП')
        result.append(dict(issue,fact=text(row,'fact',1000),tool=text(row,'tool',1000),ok=row['ok']))
    return result


def record_repeat(db,user,tid,parent,entry,findings,data,inspector):
    raw,number = db.execute("""SELECT r.data,a.number FROM act_routes r JOIN control_acts a ON r.task=a.task
                             WHERE r.task=? AND a.status='open'""",(parent,)).fetchone()
    route = json.loads(raw)
    if route['stage']!='inspection' or route['rechecks'][-1]['task']!=tid:
        raise WorkflowError('Акт уже перешёл на другой этап',409)
    failed = [x for x in findings if not x['ok']]
    verdict = 'Не соответствует' if failed else 'Соответствует'
    summary = f'ОК-КРК-{tid} · {verdict} · '+ ' | '.join(
        f"№ {x['serial']} · {x['defect']} · {x['fact']} · "+('годен' if x['ok'] else 'НП') for x in findings)
    route['rechecks'][-1].update(date=data['date'],author=inspector,findings=findings,verdict=verdict)
    route['stage'] = 'tech' if failed else 'review'
    if not failed and pending_measures(db,parent):
        route['stage'] = 'await_actions'
    if failed:
        route['remaining'] = [x['index'] for x in failed]
        route['decision'] = ''
        route['reworked'] = False
        route.pop('plan',None)
    else:
        route.pop('remaining',None)
    route['events'].append(dict(stage='inspection',title='Повторный контроль',actor=user[1],
        role=ROLES[user[2]],at=dt.datetime.now(dt.timezone.utc).isoformat(),values=dict(check=summary),
        action='Вернуть технологу на определение мер' if failed else (
            'Ожидать выполнения корректирующих действий' if route['stage']=='await_actions' else 'Передать инженеру ОТК'),
        back=bool(failed)))
    db.execute('UPDATE act_routes SET data=? WHERE task=?',(json_text(route),parent))
    db.execute('UPDATE control_acts SET recheck=?,decision=? WHERE task=?',(summary,route['decision'],parent))
    db.execute('DELETE FROM act_drafts WHERE task=?',(parent,))
    change_journal_act(db,entry,number,verdict)
    audit(db,user,'Внесён повторный контроль',number+' · '+summary[:180])


# Snapshot of the incoming-control register. Empty due means MK is not required.
INSTRUMENTS = {item['label']:item for item in json.loads(
    Path(__file__).with_name('instruments.json').read_text(encoding='utf-8'))}
TRAINING_TOOL = 'УЧ-01 — Профилометр (учебный)'


def check_instrument(label, day, review_session):
    if label == TRAINING_TOOL and not review_session:
        raise WorkflowError('Учебный прибор доступен только в режиме проверки')
    item = INSTRUMENTS.get(label)
    if item and (item['status'] != 'В эксплуатации' or item['due'] is None or
                 (item['due'] and item['due'] < day)):
        raise WorkflowError('Выберите прибор с действующим МК на дату контроля')


def submit_card(connection, user, task_id, data, task, findings=None, *, review_session=False):
    assignee, quantity, fields, check_quantity = task
    authorize(user, ('head',), assignee)
    if connection.execute('SELECT 1 FROM control_cards WHERE task=?',(task_id,)).fetchone():
        raise WorkflowError('Карта уже оформлена',409)
    if user[2]=='inspector' and connection.execute(
        'SELECT 1 FROM control_work_in_progress WHERE assignee=? AND task<>?', (assignee,task_id),
    ).fetchone():
        raise WorkflowError('Завершите текущее задание или верните его в очередь',409)
    checked = positive(data,'checked')
    rejected = positive(data,'np',0)
    if not rejected <= checked <= check_quantity:
        raise WorkflowError('Количество НП не может превышать проверенное, а проверенное — объём задания')
    control_day = iso_date(data,'date')
    description = text(data,'description',16000, bool(rejected))
    if data.get('defects') or data.get('causes'):
        raise WorkflowError('Коды причины и дефекта указывает инженер ОТК в акте')
    measurements = data.get('measurements')
    if not isinstance(measurements,list) or not 1 <= len(measurements) <= (len(findings) if findings else 36):
        raise WorkflowError('Заполните от 1 до 36 строк карты контроля')
    parsed = []
    for measurement in measurements:
        if not isinstance(measurement,dict):
            raise WorkflowError('Проверьте строки результатов')
        line = {key: text(measurement,key,1000,key=='parameter') for key in MEASUREMENT_FIELDS}
        if max(map(len,[line['middle'].splitlines(),line['middle_value'].splitlines()]))>15:
            raise WorkflowError('В форме предусмотрено до 15 промежуточных деталей на параметр')
        if not any(line[key] for key in ('first_value','middle_value','last_value','note')):
            raise WorkflowError('Укажите фактические результаты или примечание по каждому параметру')
        check_instrument(line['tool'],control_day,review_session)
        parsed.append(line)
    card = dict(date=control_day, checked=checked, np=rejected, description=description,
                defects=[], causes=[], measurements=parsed, notes=text(data,'notes',3000))
    if review_session and user[2]=='admin':
        inspector = connection.execute("SELECT id,name FROM employees WHERE id=? AND role='inspector'",(assignee,)).fetchone()
        if inspector:
            card.update(review_inspector=inspector[1],review_inspector_id=inspector[0],
                        recorded_by=user[1],recorded_by_id=user[0])
    if findings:
        card['findings'] = findings
    serial = connection.execute("SELECT COALESCE(MAX(CAST(json_extract(data,'$[0]') AS INTEGER)),0)+1 FROM records").fetchone()[0]
    row = [''] * 62
    row[0:3] = [serial,control_day,fields['product']]
    columns = {3:'drawing',4:'designation',5:'serial',6:'kis',7:'melt',8:'material',9:'mtp',10:'lot',
               11:'purpose',12:'operation',13:'operation_no',14:'control_no',17:'area',48:'project',49:'direction'}
    for idx, key in columns.items():
        row[idx] = fields[key]
    row[16] = f'ОК-КРК-{task_id}'
    row[18:21] = [quantity,checked,rejected]
    row[43] = 'Несоответствует' if rejected else 'Соответствует'
    row[45:47] = [description,card.get('review_inspector',user[1])]
    row[50] = card['notes']
    entry = connection.execute('INSERT INTO records(data) VALUES (?)',(json_text(row),)).lastrowid
    start=connection.execute('SELECT started_at FROM control_work_in_progress WHERE task=? AND assignee=?',
                             (task_id,assignee)).fetchone()
    if start:
        card['inspection_started_at']=start[0]
    connection.execute('INSERT INTO control_cards VALUES (?,?,?,?)',(task_id,user[0],entry,json_text(card)))
    connection.execute('DELETE FROM control_work_in_progress WHERE task=?',(task_id,))
    audit(connection,user,'Оформлена карта результатов контроля',f'ОК-КРК-{task_id}')
    return entry,card.get('review_inspector',user[1])


def change_journal_act(connection, entry, number, decision, issues=None):
    row = json.loads(connection.execute('SELECT data FROM records WHERE id=?',(entry,)).fetchone()[0])
    row[44],row[47] = number,decision
    if issues is not None:
        for start,field in [(21,'cause'),(32,'defect')]:
            codes = issue_codes(issues,field)
            if len(codes)>11:
                codes = codes[:10] + [', '.join(codes[10:])]
            row[start:start+11] = codes + ['']*(11-len(codes))
    connection.execute('UPDATE records SET data=? WHERE id=?',(json_text(row),entry))


def change_inspection_progress(connection, user, operation, task_id, assignee):
    authorize(user, (), assignee)
    if user[2]!='inspector' or user[0]!=assignee:
        raise WorkflowError('Начать или отложить контроль может назначенный контролёр',403)
    if operation=='return-to-queue':
        connection.execute('DELETE FROM control_work_in_progress WHERE assignee=? AND task=?',(assignee,task_id))
        return {'ok':True}
    if connection.execute('SELECT 1 FROM control_cards WHERE task=?',(task_id,)).fetchone():
        raise WorkflowError('Карта уже оформлена',409)
    current = connection.execute('SELECT task FROM control_work_in_progress WHERE assignee=?',(assignee,)).fetchone()
    if current and current[0]!=task_id:
        raise WorkflowError('Завершите текущее задание или верните его в очередь',409)
    if not current:
        connection.execute('INSERT INTO control_work_in_progress(assignee,task) VALUES (?,?)',(assignee,task_id))
    return {'ok':True}


def rework_estimates(route, rows, draft=False):
    issues, plan = current_issues(route), route['plan']
    field = 'cost' if route['direction']=='ЗРА' else 'resources'
    result, pairs = [], set()
    if not isinstance(rows,list) or len(rows)>len(issues)*len(plan):
        raise WorkflowError('Проверьте строки оценки доработки')
    for row in rows:
        if not isinstance(row,dict):
            raise WorkflowError('Проверьте строку оценки')
        i,j = row.get('issue'), row.get('measure')
        if (type(i)!=int or type(j)!=int or not 0<=i<len(issues) or
                not 0<=j<len(plan) or (i,j) in pairs):
            raise WorkflowError('Проверьте связь мероприятия с несоответствием')
        pairs.add((i,j))
        value, term = text(row,field,3000), text(row,'term',10)
        if not draft and (not value or not term):
            raise WorkflowError(f"НП № {i+1}, мероприятие № {j+1} · укажите поле «{act_route.FIELDS[field]}» и срок")
        if term:
            iso_date(row,'term')
        if field=='cost' and value and not re.fullmatch(r'[0-9]+([.,][0-9]{1,2})?',value):
            raise WorkflowError('Укажите стоимость в рублях')
        result.append(dict(issue=i,measure=j,term=term,**{field:value}))
    if not draft and (len({i for i,j in pairs})!=len(issues) or len({j for i,j in pairs})!=len(plan)):
        raise WorkflowError('Укажите оценку для каждого несоответствия и каждого мероприятия')
    return result


def measure_plan(rows, people, user, stage, draft=False):
    if not isinstance(rows,list) or len(rows)>36:
        raise WorkflowError('В акте допускается до 36 мер')
    result = []
    for row in rows:
        if not isinstance(row,dict) or row.get('category') not in ('correction','corrective'):
            raise WorkflowError('Проверьте вид мероприятия')
        owner = row.get('owner')
        name = '' if draft and not owner else act_people.executor(people,owner,WorkflowError)
        result.append(dict(category=row['category'],owner=owner,name=name,author=user[1],
                           stage=stage,description=text(row,'description',3000,not draft),
                           due=text(row,'due',10) if draft else iso_date(row,'due')))
    return result


def pending_measures(db, task, *, for_control=False):
    # Only explicitly classified corrective actions may run alongside inspection.
    rows = db.execute("""SELECT i.info FROM control_measures m
        LEFT JOIN act_measure_info i ON i.measure=m.id WHERE m.task=? AND m.completed IS NULL""", (task,))
    return any(not for_control or not raw or json.loads(raw).get('category')!='corrective'
               for raw, in rows)


def advance_after_measures(db, task, route):
    stage = route['stage']
    if stage=='work' and route['decision']=='Доработать':
        if pending_measures(db,task,for_control=True):
            return
        completed = db.execute("""SELECT i.info FROM control_measures m
            JOIN act_measure_info i ON i.measure=m.id WHERE m.task=? AND m.completed IS NOT NULL""",(task,))
        cycle = len(route.get('rechecks',[]))
        if not any(info.get('category')=='correction' and info.get('cycle',0)==cycle
                   for info in (json.loads(raw) for raw, in completed)):
            return
        route['reworked'] = True
        route['stage'] = 'check'
        action = 'Коррекция выполнена. Передано на повторное предъявление'
    elif stage=='await_actions' and not pending_measures(db,task):
        route['stage'] = 'review'
        action = 'Все мероприятия выполнены. Передано инженеру ОТК'
    else:
        return
    route['events'].append(dict(stage=stage,title=act_route.STAGES[stage][0],action=action,
        actor='Система',role='Автоматический переход',at=dt.datetime.now(dt.timezone.utc).isoformat(),
        values={},back=False))
    db.execute('UPDATE act_routes SET data=? WHERE task=?',(json_text(route),task))
    db.execute('DELETE FROM act_drafts WHERE task=?',(task,))


def issue_measures(db,task_id,route,people):
    rows = route.pop('plan',[])
    count = db.execute('SELECT COUNT(*) FROM control_measures WHERE task=?',(task_id,)).fetchone()[0]
    if count+len(rows)>36:
        raise WorkflowError('В акте допускается до 36 мер')
    for row in rows:
        act_people.executor(people,row['owner'],WorkflowError)
        key = db.execute("""INSERT INTO control_measures(task,assignee,kind,cause,description,due)
                            VALUES (?,?,?,?,?,?)""",
                         (task_id,row['owner'],'technical' if row['stage']=='tech' else 'design',
                          row.get('cause',''),row['description'],row['due'])).lastrowid
        info = dict(category=row['category'],author=row['author'],cycle=len(route.get('rechecks',[])))
        db.execute('INSERT INTO act_measure_info VALUES (?,?)',(key,json_text(info)))


def mutate(connection, user, operation, task_id, data, *, review_session=False):
    if not isinstance(data,dict):
        raise WorkflowError('Некорректные данные формы')
    connection.execute('BEGIN IMMEDIATE')
    if operation=='task':
        return {'id':create_task(connection,user,data)}
    record = connection.execute('''
        SELECT t.assignee,t.quantity,t.data,COALESCE(rt.check_quantity,t.quantity)
        FROM control_tasks t LEFT JOIN control_request_tasks rt ON rt.task=t.id WHERE t.id=?
    ''',(task_id,)).fetchone()
    if record is None:
        raise WorkflowError('Задание не найдено',404)
    task = (*record[:2],json.loads(record[2]),record[3])
    if operation in ('start','return-to-queue'):
        return change_inspection_progress(connection,user,operation,task_id,task[0])
    repeat = connection.execute('SELECT parent,issues FROM act_rechecks WHERE task=?',(task_id,)).fetchone()
    if operation=='card':
        if repeat:
            authorize(user,(),task[0])
            findings = repeat_findings(json.loads(repeat[1]),data)
            failed = [x for x in findings if not x['ok']]
            data = dict(data,checked=task[3],np=len({x['serial'].lower() for x in failed}),
                        description='\n'.join(f"№ {x['serial']} · {x['description']} · {x['fact']}" for x in failed))
            data['measurements'] = [dict(operation_no=task[2]['operation_no'],parameter=x['description'][:1000],
                first=x['serial'],first_value=x['fact'],tool=x['tool'],note='Соответствует' if x['ok'] else 'Не соответствует')
                for x in findings]
        entry,inspector = submit_card(connection,user,task_id,data,task,findings if repeat else None,review_session=review_session)
        if repeat:
            record_repeat(connection,user,task_id,repeat[0],entry,findings,data,inspector)
        return {'entry':entry}
    if repeat:
        raise WorkflowError('Повторная карта уже связана с исходным актом',409)
    saved = connection.execute('SELECT entry,data FROM control_cards WHERE task=?',(task_id,)).fetchone()
    if saved is None or not json.loads(saved[1])['np']:
        raise WorkflowError('Акт ОК доступен только для карты с несоответствием',409)
    entry,card_data = saved
    card = json.loads(card_data)
    act = connection.execute('SELECT number,status,decision FROM control_acts WHERE task=?',(task_id,)).fetchone()
    people = act_people.directory(connection)
    grants = act_people.assigned(people,user)
    if operation=='act':
        if 'engineer' not in grants:
            authorize(user, ())
        if act:
            return {'number':act[0]}
        route = act_route.new(data.get('direction', task[2].get('direction')), WorkflowError)
        today = local_day()
        number = f'ОК-{task_id}/{today:%y}'
        connection.execute("INSERT INTO control_acts(task,number,issued,author,status) VALUES (?,?,?,?,'open')",
                           (task_id,number,today.isoformat(),user[0]))
        connection.execute('INSERT INTO act_routes VALUES (?,?)', (task_id, json_text(route)))
        change_journal_act(connection,entry,number,'Оформлено')
        audit(connection,user,'Оформлен акт ОК',number)
        return {'number':number}
    if not act or act[1]!='open':
        raise WorkflowError('Акт отсутствует или уже утверждён',409)
    number = act[0]
    saved_route = connection.execute('SELECT data FROM act_routes WHERE task=?', (task_id,)).fetchone()
    if saved_route and operation not in ('measure', 'measure-result','delegate'):
        if operation in ('draft','material'):
            route = json.loads(saved_route[0])
            state = act_route.view(route, user, ROLES, DECISIONS, grants, people, local_day().isoformat())
            attachment = data.get('measure') if operation=='material' else None
            if attachment is not None:
                owner = connection.execute('SELECT assignee FROM control_measures WHERE task=? AND id=? AND completed IS NULL',
                                           (task_id,positive(data,'measure'))).fetchone()
                if not owner or (owner[0]!=user[0] and 'head' not in grants and user[2]!='admin'):
                    raise WorkflowError('Недоступная мера',403)
            elif not state['options']:
                raise WorkflowError('Нет прав на изменение этого этапа',403)
            if data.get('version') != len(route['events']):
                raise WorkflowError('Этап изменился. Обновите карточку.',409)
            if operation == 'draft':
                fields = {key:text(data,key,3000) for key in act_route.FIELDS if key in data}
                if route['stage']=='check':
                    if data.get('due'):
                        fields['due'] = iso_date(data,'due')
                    if data.get('inspector') or data.get('directory_assignee'):
                        fields.update(repeat_recipient(connection,data)[0])
                if route['stage'] in ACT_RECIPIENTS:
                    key,role = ACT_RECIPIENTS[route['stage']]
                    if data.get(key) is not None:
                        fields[key] = act_people.specialist(people,data[key],route['direction'],role,WorkflowError)['id']
                if route['stage']=='estimate' and route.get('issues') and route.get('plan'):
                    fields['estimates'] = rework_estimates(route,data.get('estimates',[]),True)
                if 'issues' in data:
                    if route['stage'] not in ('issued','correct'):
                        raise WorkflowError('Изменять несоответствия может инженер при оформлении',403)
                    fields['issues'] = act_issues(connection,data['issues'],card['np'],draft=True)
                if 'issue_causes' in data:
                    if route['stage']!='analysis' or not any(not o['back'] for o in state['options']):
                        raise WorkflowError('Коды причин доступны инженеру при анализе решений',403)
                    fields['issues'] = classify_issues(connection,route,data['issue_causes'],draft=True)
                if 'plan' in data:
                    if route['stage'] not in ('tech','design'):
                        raise WorkflowError('Мероприятия можно заполнять только при определении мер',403)
                    if data['plan'] and fields.get('decision') not in DECISIONS:
                        raise WorkflowError('Сначала выберите решение по акту')
                    fields['plan'] = measure_plan(data['plan'],people,user,route['stage'],True)
                connection.execute('INSERT OR REPLACE INTO act_drafts VALUES (?,?,?)',
                                   (task_id,user[0],json_text(fields)))
                return {'ok':True}
            name = text(data,'name',255,True)
            content = base64.b64decode(text(data,'content',15000000,True),validate=True)
            if not content or len(content)>10*1024*1024:
                raise WorkflowError('Допустимый размер файла до 10 МБ')
            mime = 'application/octet-stream'
            if content.startswith(b'\xff\xd8\xff'):
                mime = 'image/jpeg'
            elif content.startswith(b'\x89PNG\r\n\x1a\n'):
                mime = 'image/png'
            item = connection.execute('INSERT INTO act_materials(task,author,name,mime,content) VALUES (?,?,?,?,?)',
                                      (task_id,user[0],name,mime,content)).lastrowid
            if attachment:
                connection.execute('INSERT INTO act_measure_files VALUES (?,?)',(item,attachment))
            audit(connection,user,'Добавлен материал акта',number+' · '+name)
            return dict(id=item, name=name, measure=attachment, photo=mime.startswith('image/'))
        if operation != 'route':
            raise WorkflowError('Используйте текущий этап согласования акта', 403)
        route = json.loads(saved_route[0])
        event = act_route.advance(route, user, ROLES, DECISIONS, data, WorkflowError, grants, people, local_day().isoformat())
        stage = event['stage']
        if stage=='check' and route['stage']=='inspection':
            assign_repeat(connection,user,task_id,number,route,event,data,task)
        if stage=='estimate' and not event['back'] and route.get('issues') and route.get('plan'):
            event['estimates'] = rework_estimates(route,data.get('estimates'))
            event['items'] = current_issues(route)
            event['activities'] = route['plan']
        if stage in ACT_RECIPIENTS and not event['back']:
            key,role = ACT_RECIPIENTS[stage]
            route[key] = event[key] = act_people.specialist(
                people,data.get(key),route['direction'],role,WorkflowError)
        if stage in ('issued','correct'):
            issues = act_issues(connection,data.get('issues'),card['np'])
            route.pop('remaining',None)
            route['issues'] = event['issues'] = issues
            change_journal_act(connection,entry,number,'На согласовании',issues)
        if stage in ('tech','design') and not event['back']:
            previous = route.get('plan',[])
            keep = [m for m in previous if m['stage']!=stage]
            additions = measure_plan(data.get('plan',[]),people,user,stage)
            route['plan'] = additions + keep if stage=='tech' else keep + additions
            if stage=='design' and route['decision']=='Доработать' and not any(
                    m['category']=='correction' for m in route['plan']):
                raise WorkflowError('Для доработки добавьте строку в раздел «Коррекция»')
            if len(route['plan'])>36:
                raise WorkflowError('В акте допускается до 36 мер')
            event['plan'] = additions
        if stage=='analysis' and not event['back']:
            issues = classify_issues(connection,route,data.get('issue_causes'))
            route['issues'] = event['issues'] = issues
            change_journal_act(connection,entry,number,'На согласовании',issues)
            issue_measures(connection,task_id,route,people)
        if route['stage'] in ('check','inspection') and pending_measures(connection,task_id,for_control=True):
            raise WorkflowError('Сначала завершите коррекцию по всем несоответствиям',409)
        if route['stage'] in ('final','done') and pending_measures(connection,task_id):
            raise WorkflowError('Сначала завершите назначенные меры', 409)
        connection.execute('DELETE FROM act_drafts WHERE task=?',(task_id,))
        connection.execute('UPDATE act_routes SET data=? WHERE task=?', (json_text(route), task_id))
        connection.execute('UPDATE control_acts SET decision=? WHERE task=?', (route['decision'], task_id))
        if 'check' in event['values']:
            connection.execute('UPDATE control_acts SET recheck=? WHERE task=?', (event['values']['check'], task_id))
        if route['stage'] == 'done':
            connection.execute("UPDATE control_acts SET status='approved', approved_by=? WHERE task=?", (user[0], task_id))
            change_journal_act(connection, entry, number, route['decision'])
            audit(connection, user, 'Утверждён акт ОК', number)
        else:
            audit(connection, user, event['title']+' · '+event['action'], number)
        return {'stage':route['stage']}
    if operation in ('act-review','act-submit'):
        authorize(user,('engineer','head'))
        event = ACT_REVIEWED if operation=='act-review' else ACT_SUBMITTED
        if connection.execute(
            'SELECT 1 FROM audit WHERE target=? AND action=? AND id=('
            'SELECT MAX(id) FROM audit WHERE target=? OR substr(target,1,length(?))=?)',
            (number,event,number,number+' · ',number+' · '),
        ).fetchone():
            return {'ok':True}
        if operation=='act-submit' and connection.execute(
            'SELECT 1 FROM control_measures WHERE task=? AND completed IS NULL',(task_id,),
        ).fetchone():
            raise WorkflowError('Сначала завершите назначенные меры',409)
        audit(connection,user,event,number)
    elif operation=='measure':
        if saved_route:
            raise WorkflowError('Укажите меры при принятии решения ОГТ или ОИиР / КО',409)
        authorize(user,('engineer','head'))
        assignee = employee(connection,positive(data,'assignee'))
        kind = text(data,'kind')
        if kind not in ('technical','design'):
            raise WorkflowError('Выберите вид корректирующей меры')
        defect = text(data,'defect',30)
        if defect and defect not in card['defects']:
            raise WorkflowError('Выберите код из карты контроля')
        if connection.execute('SELECT COUNT(*) FROM control_measures WHERE task=?',(task_id,)).fetchone()[0]>=36:
            raise WorkflowError('В форму акта можно включить до 36 мер')
        result = connection.execute('''
            INSERT INTO control_measures(task,assignee,kind,cause,description,due,defect) VALUES (?,?,?,?,?,?,?)
        ''',(task_id,assignee[0],kind,text(data,'cause',3000),text(data,'description',6000,True),iso_date(data,'due'),defect))
        audit(connection,user,'Назначена корректирующая мера',f'{number} · мера {result.lastrowid}')
    elif operation in ('measure-result','delegate'):
        measure = positive(data,'measure')
        assigned = connection.execute('SELECT assignee,completed,due FROM control_measures WHERE task=? AND id=?',
                                      (task_id,measure)).fetchone()
        if not assigned:
            raise WorkflowError('Мера не найдена',404)
        if saved_route:
            if 'head' not in grants:
                authorize(user,(),assigned[0])
        else:
            authorize(user,('head',),assigned[0])
        if assigned[1]:
            raise WorkflowError('Результат по мере уже сохранён',409)
        raw = connection.execute('SELECT info FROM act_measure_info WHERE measure=?',(measure,)).fetchone()
        info = json.loads(raw[0]) if raw else {}
        if operation=='delegate':
            if not saved_route:
                raise WorkflowError('Делегирование доступно для актов БП v.11')
            target = positive(data,'assignee')
            name = act_people.executor(people,target,WorkflowError)
            if target == assigned[0]:
                raise WorkflowError('Выберите другого исполнителя')
            info.setdefault('transfers',[]).append(dict(actor=user[1],before=people[assigned[0]]['name'],
                after=name,day=local_day().isoformat(),reason=text(data,'reason',500,True)))
            connection.execute('INSERT OR REPLACE INTO act_measure_info VALUES (?,?)',(measure,json_text(info)))
            connection.execute('UPDATE control_measures SET assignee=? WHERE id=?',(target,measure))
            audit(connection,user,'Передана мера',f'{number} · мера {measure} · {name}')
            return {'ok':True}
        if saved_route and assigned[2]<local_day().isoformat():
            info['delay'] = text(data,'delay',1000)
            if not info['delay']:
                raise WorkflowError('Укажите причину просрочки')
        info['completed_by'] = user[1]
        if saved_route and review_session and user[2]=='admin':
            executor = connection.execute('SELECT name FROM employees WHERE id=?',(assigned[0],)).fetchone()
            info.update(executor_id=assigned[0],executor_name=executor[0],recorded_by_id=user[0],
                        recorded_at=dt.datetime.now(dt.timezone.utc).isoformat())
        connection.execute('INSERT OR REPLACE INTO act_measure_info VALUES (?,?)',(measure,json_text(info)))
        connection.execute('UPDATE control_measures SET result=?,completed=? WHERE id=?',
                           (text(data,'result',6000,True),local_day().isoformat(),measure))
        audit(connection,user,'Выполнена корректирующая мера',f'{number} · мера {measure}')
        if saved_route:
            advance_after_measures(connection,task_id,json.loads(saved_route[0]))
    elif operation=='recheck':
        authorize(user,('engineer','head'),task[0])
        result = text(data,'result',6000,True)
        connection.execute('UPDATE control_acts SET recheck=? WHERE task=?',(result,task_id))
        audit(connection,user,'Внесён повторный контроль',number)
    elif operation=='approve':
        authorize(user,('head',))
        decision = text(data,'decision')
        if decision not in DECISIONS:
            raise WorkflowError('Выберите решение по акту ОК')
        if connection.execute('SELECT 1 FROM control_measures WHERE task=? AND completed IS NULL',(task_id,)).fetchone():
            raise WorkflowError('Сначала завершите назначенные меры',409)
        if decision=='Доработать' and not connection.execute('SELECT recheck FROM control_acts WHERE task=?',(task_id,)).fetchone()[0]:
            raise WorkflowError('Для доработки нужен результат повторного контроля',409)
        connection.execute("UPDATE control_acts SET status='approved',decision=?,approved_by=? WHERE task=?",
                           (decision,user[0],task_id))
        change_journal_act(connection,entry,number,decision)
        audit(connection,user,'Утверждён акт ОК',number)
    else:
        raise WorkflowError('Действие не найдено',404)
    return {'ok':True}


def native_remarks(connection):
    result = []
    for id_, entry, number, issued, creator, name, kind, cause, desc, due, summary, completed, defect, raw in connection.execute('''
        SELECT m.id,c.entry,a.number,a.issued,author.name,e.name,m.kind,m.cause,m.description,m.due,
               m.result,m.completed,m.defect,t.data
        FROM control_measures m JOIN control_acts a ON a.task=m.task JOIN control_cards c ON c.task=m.task
        JOIN control_tasks t ON t.id=m.task JOIN employees e ON e.id=m.assignee JOIN employees author ON author.id=a.author
        ORDER BY m.id
    '''):
        fields=json.loads(raw)
        result.append(dict(number=f'ОК-{id_}', entry=entry, act=number, date=issued, author=creator, owner=name,
                           cause=cause, description=desc, technical=desc if kind=='technical' else '',
                           design=desc if kind=='design' else '', deadline=due, result=summary, tracker='',
                           status='Закрыт' if completed else 'В работе', codes=defect,
                           mtp=fields['mtp'], designation=fields['designation'], operation=fields['operation_no']))
    return result


def act_description(book, number, issues):
    lines = [' · '.join(filter(None,[f'{i}. Изделие № '+r['serial'],r['defect'],r['cause'],r['description']]))
             for i,r in enumerate(issues,1)]
    # The form reserves 25 lines for the description and 11 entries per code list.
    wrapped = [part for line in lines for paragraph in line.splitlines()
               for part in textwrap.wrap(paragraph,76)]
    if len(wrapped)<=25 and all(len(issue_codes(issues,k))<=11 for k in ('defect','cause')):
        return '\n'.join(lines)
    annex = book.create_sheet('Несоответствия')
    annex.column_dimensions['A'].width = 110
    areas = []
    for page,start in enumerate(range(0,len(wrapped),36),1):
        first = annex.max_row+1 if areas else 1
        heading = annex.cell(first,1,f'Акт {number} · Несоответствия · Приложение, лист {page}')
        heading.font = openpyxl.styles.Font(bold=True,size=13)
        for row,line in enumerate(wrapped[start:start+36],first+1):
            cell = annex.cell(row,1,line)
            cell.data_type = 's'
            annex.row_dimensions[row].height = 21
        areas.append(f'A{first}:A{annex.max_row}')
    annex.print_area = areas
    annex.sheet_properties.pageSetUpPr.fitToPage = True
    annex.page_setup.fitToWidth = annex.page_setup.fitToHeight = 1
    return f'Несоответствий · {len(lines)}. Номера изделий, коды и описания см. в приложении «Несоответствия».'


def workbook_document(task, kind, dictionaries):
    data = task['fields']
    card = task['card']
    act = task['act']
    if not card or (kind=='act' and not act):
        raise WorkflowError('Документ ещё не оформлен',404)
    path = FORMS / ('inspection-card.xlsx' if kind=='card' else 'nonconformity-act.xlsx')
    book = openpyxl.load_workbook(path, keep_links=False)
    sheet = book.active

    def put(address, value):
        cell = sheet[address]
        cell.value = value
        if isinstance(value,str):
            cell.data_type='s'
        elif isinstance(value,dt.date):
            cell.number_format = 'dd.mm.yyyy'

    def assign(values):
        for address, value in values.items():
            put(address,value)

    if kind=='card':
        def operation(line):
            return line['operation_no'] or data['operation_no'] or data['control_no']

        templates = {sheet.title.removeprefix('КРК '):sheet for sheet in book.worksheets}
        image_sources = {code:[(image._data(),deepcopy(image.anchor)) for image in template._images]
                         for code,template in templates.items()}
        task_codes = (data['control_no'],data['operation_no'])
        batches = []
        for operation_no,measurements in groupby(enumerate(card['measurements'],1),lambda pair: operation(pair[1])):
            form_code = next((str(value).lstrip('0') for value in (operation_no,*task_codes)
                              if str(value).lstrip('0') in templates),'15')
            group = list(measurements)
            batches.extend((form_code,group[offset:offset+2]) for offset in range(0,len(group),2))
        issued_sheets = []
        for page,(form_code,lines) in enumerate(batches,1):
            template = templates[form_code]
            sheet = book.copy_worksheet(template)
            sheet.title = f'Печать {page}'
            issued_sheets.append((sheet,template.title))
            reference_note = template['E12'].value or ''
            sheet.print_area = 'A1:AC23'
            for payload,anchor in image_sources[form_code]:
                logo = Image(io.BytesIO(payload))
                logo.anchor = deepcopy(anchor)
                sheet.add_image(logo)
            identifier = f'№ ОК-КРК-{task["id"]}'
            if len(batches)>1:
                identifier += f' · {page}/{len(batches)}'
            notes = [reference_note, card['notes']]
            notes.extend(f'Параметр {sequence}: {line["note"]}' for sequence,line in lines if line.get('note'))
            assign({'X1':identifier,'D2':' / '.join(filter(None,[data['product'],data['designation']])),
                    'D3':data['serial'],'D4':task['quantity'],'D5':data['melt'],'D6':data['standard'],
                    'D7':data['supplier'],'X2':dt.date.fromisoformat(card['date']),'X3':task['inspector'],
                    'E12':'\n'.join(filter(None,notes)),
                    'E13':'Заключение по результатам контроля: ' +
                           ('Несоответствует' if card['np'] else 'Соответствует')})
            put('B15',operation(lines[0][1]))
            for index,(sequence,result) in enumerate(lines):
                line = 15+index*2
                assign({f'A{line}':sequence,
                        f'C{line}':result['parameter'],f'D{line}':result['tool'],
                        f'E{line}':result['first'],f'E{line+1}':result['first_value'],
                        f'X{line}':result['last'],f'X{line+1}':result['last_value'],
                        f'AB{line}':result.get('np_parts',''),f'AC{line}':result.get('np_decisions','')})
                for field,row in [('middle',line),('middle_value',line+1)]:
                    for col,value in enumerate(result[field].splitlines(),9):
                        if col>23:
                            raise WorkflowError('В карте более 15 промежуточных деталей. Разбейте измерения по параметрам.')
                        put(f'{get_column_letter(col)}{row}',value)

        for template in templates.values():
            book.remove(template)
        for page,(issued_sheet,title) in enumerate(issued_sheets,1):
            issued_sheet.title = title if page==1 else f'{title} л{page}'
        book.active = 0
    else:
        route = act.get('route') or {}
        issues = route.get('draft',{}).get('issues',route.get('issues'))
        if issues is not None:
            card = dict(card,causes=issue_codes(issues,'cause'),defects=issue_codes(issues,'defect'),
                        description=act_description(book,act['number'],issues))
        issued = dt.date.fromisoformat(act['issued'])
        assign({'G4':act['number'],'I4':issued,'L4':'Лист: 1','N4':'Листов: 3',
                'A6':data['drawing'] or data['product'],'C6':data['designation'],'D6':data['area'],
                'E6':data['mtp'],'F6':data['control_no'],'G6':data['material'],'H6':card['checked'],
                'I6':card['np'],'J6':data['serial'],'K6':data['melt'],'L6':data['kis'],'M6':data['purpose'],
                'N6':data['project'],'B13':card['description'],'D38':act['author'],'D39':f'ОК-КРК-{task["id"]}',
                'E51':act['number'],'H51':issued,'L51':'Лист: 2','M51':'Листов: 3','D89':act['decision'],
                'E90':act['number'],'H90':issued,'L90':'Лист: 3','M90':'Листов: 3',
                'F93':act['recheck'],'G131':act['number'],'I131':issued,'D127':act['approver'] or ''})
        put('B12',f'Результаты ВИК смотри в картах результатов контроля № ОК-КРК-{task["id"]}')
        for i,(code,description) in enumerate(dictionaries.get('Код причины НП',{}).items(),133):
            if i>189:
                break
            put(f'A{i}',f'{code} — {description}')
        if act['approver']:
            put('H2',act['approver'])
        for column, desc_column, codes, name in [('B','C',card['causes'],'Код причины НП'),
                                                  ('H','I',card['defects'],'Код дефекта НП')]:
            for i, code in enumerate(codes[:11],40):
                put(f'{column}{i}',code)
                put(f'{desc_column}{i}',dictionaries.get(name,{}).get(code,''))
        if act.get('route'):
            events = act['route']['events']
            checks = [e for e in events if 'check' in e['values']]
            for i, check in enumerate(checks[-24:],93):
                at = dt.datetime.fromisoformat(check['at']).astimezone(dt.timezone(dt.timedelta(hours=3)))
                assign({f'F{i}':check['values']['check'], f'I{i}':check['actor'], f'M{i}':at.date()})
            notes = {}
            for event in events:
                for key in ('facts','cause','actions','work','opinion','correction'):
                    if key in event['values']:
                        notes[key] = event['values'][key]
            for i,(key,value) in enumerate(notes.items(),118):
                assign({f'A{i}':i-117, f'B{i}':act_route.FIELDS[key]+' — '+value})
        for i, measure in enumerate(act['measures'][:36],53):
            assign({f'A{i}':i-52,f'B{i}':measure['description'],f'J{i}':measure['name'],
                    f'L{i}':dt.date.fromisoformat(measure['due']),
                    f'M{i}':' · '.join(filter(None,[measure['completed'],measure['result']]))})
    output = io.BytesIO()
    book.save(output)
    book.close()
    return output.getvalue()
