"""Department assignments. All writes run inside one SQLite transaction."""
import base64
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path

import openpyxl
from workflow import WorkflowError, employee_name_key

SCHEMA = """
CREATE TABLE IF NOT EXISTS assignments(
 id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES employees(id),
 assignee INTEGER REFERENCES employees(id), state TEXT NOT NULL, version INTEGER NOT NULL,
 details TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assignment_files(
 id INTEGER PRIMARY KEY, assignment INTEGER NOT NULL REFERENCES assignments(id),
 name TEXT NOT NULL, content BLOB NOT NULL);
"""
STATES = dict(draft='Черновик', assigned='Назначена', work='В работе',
              returned='На доработке', review='На проверке', done='Принята', paused='Приостановлена', cancelled='Отменена', template='Шаблон')
MSK = timezone(timedelta(hours=3))


def clock():
    return datetime.now(MSK).isoformat(timespec='minutes')[:16]


def manager(user):
    return user[2] in ('admin', 'head')


def staff(db):
    accounts = {}
    for uid, name in db.execute("""SELECT id,name FROM employees
            WHERE secret<>'' AND role IN ('engineer','inspector','head') ORDER BY id"""):
        accounts.setdefault(employee_name_key(name), []).append(uid)
    result = []
    for name, position in db.execute("SELECT name,position FROM staff_directory WHERE directory='otk' ORDER BY name"):
        ids = accounts.get(employee_name_key(name), [])
        result.append(dict(id=ids[0] if len(ids)==1 else None, name=name, position=position))
    return result


def allowed(user, task):
    if user[0] == task['owner']:
        return True
    return task['state'] not in ('draft','template') and (manager(user) or user[0] in (task['assignee'],task['helper']))


def checklist_progress(task):
    total = len(task['checklist'])
    done = len(task['completed'])
    # Round half up as in Math.round, reserving 100% for a full list.
    percent = (200 * done + total) // (2 * total)
    limit = 90 if task['state'] == 'returned' else (99 if done < total else 100)
    return min(limit, percent)


def unpack(row):
    uid, owner, assignee, state, version, raw = row
    task = dict(json.loads(raw), id=uid, owner=owner, assignee=assignee, state=state, version=version)
    if task.get('checklist') and state in ('work', 'returned'):
        task['progress'] = checklist_progress(task)
    return task


def get(db, user, uid):
    row = db.execute('SELECT * FROM assignments WHERE id=?',(uid,)).fetchone()
    if not row or not allowed(user, unpack(row)):
        raise WorkflowError('Поручение недоступно',403)
    return unpack(row)


def registry(db, user):
    lead = manager(user)
    people = staff(db) if lead else []
    tasks = [t for t in map(unpack, db.execute('SELECT * FROM assignments ORDER BY id DESC')) if allowed(user,t)]
    acts = [dict(id=i, number=n) for i,n in db.execute('SELECT task,number FROM control_acts ORDER BY task DESC')] if lead else []
    return dict(user=user[0], lead=lead, people=people, tasks=tasks, acts=acts, states=STATES, now=clock(), serverTime=int(datetime.now(MSK).timestamp()*1000))


def attachment(db, user, task, file_id):
    get(db,user,task)
    row = db.execute('SELECT name,content FROM assignment_files WHERE assignment=? AND id=?',(task,file_id)).fetchone()
    if not row:
        raise WorkflowError('Файл недоступен',404)
    return row


def check(ok, message='Действие недоступно на этом этапе'):
    if not ok:
        raise WorkflowError(message,400)


def attach_files(db, uid, payload):
    uploads = payload.get('files', [])
    if payload.get('file'):  # Version 1.3 sent one file at the top level.
        check(not uploads)
        uploads = [payload]
    check(isinstance(uploads, list) and len(uploads) <= 10, 'Выберите до 10 файлов')
    total = 0
    files = []
    for item in uploads:
        check(isinstance(item, dict))
        name = item.get('filename')
        check(isinstance(name, str) and 0 < len(name) <= 200 and
              Path(name).suffix.lower() in ('.pdf','.docx','.xlsx','.jpg','.jpeg','.png','.doc','.xls')
              and not any(ord(c)<32 or c in '/\\' for c in name),
              'Выберите PDF, Word, Excel, JPG или PNG')
        check(isinstance(item.get('file'), str))
        try:
            content = base64.b64decode(item['file'], validate=True)
        except ValueError:
            raise WorkflowError('Повреждено вложение', 400)
        total += len(content)
        check(0 < len(content) <= 15*1024**2, 'Размер файла должен быть от 1 байта до 15 МБ')
        check(total <= 20*1024**2, 'Общий размер вложений за один раз до 20 МБ')
        file_id = db.execute('INSERT INTO assignment_files(assignment,name,content) VALUES (?,?,?)',
                             (uid,name,content)).lastrowid
        files.append(dict(file=file_id, filename=name))
    return files


ACTIVE = ('assigned', 'work', 'returned')
INTERVALS = ('', 'day', 'week', 'month')


def next_deadline(due, cycle, now, anchor):
    from calendar import monthrange
    date = datetime.fromisoformat(due)
    current = datetime.fromisoformat(now)
    if cycle == 'month':
        offset = max(1, (current.year-date.year)*12 + current.month-date.month)
        while True:
            year, month = divmod(date.year*12 + date.month-1 + offset, 12)
            check(year <= 9999, 'Достигнут предел календаря')
            candidate = date.replace(year=year, month=month+1, day=min(anchor, monthrange(year,month+1)[1]))
            if candidate > current:
                break
            offset += 1
    else:
        step = timedelta(days=1 if cycle == 'day' else 7)
        try:
            candidate = date + step * max(1, (current-date)//step + 1)
        except OverflowError:
            raise WorkflowError('Достигнут предел календаря',400)
    return candidate.isoformat(timespec='minutes')


def repeat_assignment(db, t, now):
    # Runs inside the acceptance transaction. Only copy the original instructions.
    anchor = t.get('anchor', int(t['due'][8:10]))
    due = next_deadline(t['due'], t['cycle'], now, anchor)
    uid = db.execute("INSERT INTO assignments(owner,assignee,state,version,details) VALUES (?,?,'assigned',1,'{}')",
                     (t['owner'], t['assignee'])).lastrowid
    fields = ('ownerName','assigneeName','helper','helperName','title','body','expected',
              'priority','category','act','actNumber','checklist','cycle')
    new = {k:t[k] for k in fields if k in t}
    number = f'З-{uid:03d}/{now[2:4]}'
    event = dict(at=now, author='Система', actor=None, label='Повторное поручение', text=t['number'], files=[])
    for h in t['history']:
        if 'progress' in h or h.get('kind') == 'helper':
            continue
        for f in h.get('files', [h] if 'file' in h else []):
            copy = db.execute('INSERT INTO assignment_files(assignment,name,content) SELECT ?,name,content FROM assignment_files WHERE assignment=? AND id=?',
                              (uid,t['id'],f['file']))
            if copy.rowcount:
                event['files'].append(dict(file=copy.lastrowid,filename=f['filename']))
    new.update(number=number, previous=t['id'], due=due, originalDue=due, anchor=anchor,
               report='', progress=0, completed=[], history=[event])
    db.execute('UPDATE assignments SET details=? WHERE id=?',(json.dumps(new,ensure_ascii=False),uid))
    t['following'] = uid


def manage(db, user, t, action, field, event):
    state = t['state']
    owner = manager(user) and user[0] == t['owner']
    reason = field('reason')
    pending = t.get('extension')
    if action == 'helperReport':
        check(state in ACTIVE and t.get('helper') == user[0])
        text = field('helperText')
        check(text, 'Заполните отчёт соисполнителя')
        event.update(kind='helper', label='Отчёт соисполнителя', text=text)
        return
    if action in ('requestDue','approveDue','rejectDue','setDue'):
        check(state in ACTIVE)
        if action == 'requestDue':
            check(user[0] == t['assignee'] and not pending)
        else:
            check(owner)
            check(bool(pending) == (action != 'setDue'))
        if action == 'rejectDue':
            check(reason, 'Укажите причину отказа')
            t.pop('extension')
            event.update(label='Перенос отклонён', text=reason)
            return
        due = field('newDue',16) or (pending or {}).get('due','')
        try:
            valid = datetime.strptime(due,'%Y-%m-%dT%H:%M').isoformat(timespec='minutes') == due
        except ValueError:
            valid = False
        check(valid and due > event['at'] and due != t['due'], 'Укажите новый будущий срок по Москве')
        check(reason or action=='approveDue','Укажите причину')
        event.update(text=f"{t['due'].replace('T',' ')} → {due.replace('T',' ')} МСК. {reason}")
        if action == 'requestDue':
            check(due > t['due'], 'Новый срок должен быть позже текущего')
            t['extension'] = dict(due=due,reason=reason)
            event['label'] = 'Запрошен перенос срока'
        else:
            t.setdefault('originalDue',t['due'])
            t.update(due=due, transfers=t.get('transfers',0)+1, anchor=int(due[8:10]))
            t.pop('extension',None)
            event['label'] = 'Перенос согласован' if pending else 'Срок изменён'
        return
    check(owner)
    if action == 'stopCycle':
        check(t.get('cycle') and state in (*ACTIVE,'paused','review'))
        t['cycle']=''
        event['label']='Повторение отключено'
        return
    if action == 'resume':
        check(state=='paused')
        t['state']=t.pop('beforePause')
        event['label']='Работа возобновлена'
        return
    check(reason,'Укажите причину')
    event['text']=reason
    if action == 'pause':
        check(state in ACTIVE)
        t.update(beforePause=state,state='paused')
        event['label']='Работа приостановлена'
    elif action == 'cancel':
        check(state in (*ACTIVE,'paused','review'))
        t.update(state='cancelled',cycle='')
        t.pop('extension',None)
        event['label']='Поручение отменено'
    elif action == 'reassign':
        check(state in ACTIVE)
        members = {str(a['id']):a for a in staff(db) if a['id']}
        person = members.get(field('newPerson',20))
        check(person and person['id'] not in (t['assignee'],t.get('helper')), 'Выберите другого ответственного')
        event.update(label='Ответственный изменён',text=f"{t['assigneeName']} → {person['name']}. {reason}")
        t.update(assignee=person['id'],assigneeName=person['name'],state='assigned')
        t.pop('extension',None)
    else:
        raise WorkflowError('Неизвестное действие',400)


def change(db,user,p):
    check(isinstance(p,dict))
    db.execute('BEGIN IMMEDIATE')
    uid, action = p.get('id'), p.get('action')
    check(p.get('user')==user[0], 'Пользователь изменился. Обновите страницу.')
    now = clock()
    if uid is None:
        check(manager(user) and action in ('save','assign','template'))
        uid = db.execute("INSERT INTO assignments(owner,state,version,details) VALUES (?,'draft',0,'{}')",
                         (user[0],)).lastrowid
        t = dict(owner=user[0],ownerName=user[1],state='draft',version=0,history=[],progress=0,
                 number=f'З-{uid:03d}/{now[2:4]}',report='',assignee=None)
    else:
        t = get(db,user,uid)
        if p.get('version') != t['version']:
            raise WorkflowError('Поручение изменилось. Обновите страницу.',409)
    def field(key, limit=5000):
        value = p.get(key,'')
        check(isinstance(value,str) and len(value)<=limit,'Проверьте длину поля')
        return value.strip()

    event = dict(at=now, author=user[1], actor=user[0])
    state = t['state']
    if 'checklist' in p:
        check(action in ('save','assign','template'))
    if 'completed' in p:
        check(action in ('progress','submit'))
    if action == 'comment':
        check(state not in ('draft','done','cancelled','template') and user[0] in (t['owner'], t['assignee'], t.get('helper')),
              'Обсуждение доступно участникам открытого поручения')
        text = field('comment')
        check(text, 'Введите комментарий')
        event.update(label='Комментарий', text=text, kind='comment')
        # BEGIN IMMEDIATE serializes appends. Keep the report version valid for other participants.
        raw = db.execute('SELECT details FROM assignments WHERE id=?',(uid,)).fetchone()[0]
        details = json.loads(raw)
        details['history'].append(event)
        db.execute('UPDATE assignments SET details=? WHERE id=?',(json.dumps(details,ensure_ascii=False),uid))
        return dict(id=uid, comments=[h for h in details['history'] if h.get('kind')=='comment'])
    if action in ('save','assign','template'):
        check(manager(user) and user[0]==t['owner'] and (state=='draft' or (state=='template' and action=='template')))
        members = {a['id']:a['name'] for a in staff(db) if a['id']}
        for key in ('assignee','helper'):
            person = int(p.get(key) or 0) or None
            check(not person or person in members,'Выберите сотрудника с учётной записью')
            t[key], t[key+'Name'] = person, members.get(person,'')
        check(not t['helper'] or t['helper']!=t['assignee'],'Выберите другого соисполнителя')
        t.update(title=field('title',180),body=field('body'),expected=field('expected'),
                 priority=field('priority',30),category=field('category',80),due=field('due',16))
        check(t['title'],'Введите название')
        if 'checklist' in p:
            t['checklist'] = [line.strip() for line in field('checklist').splitlines() if line.strip()]
            t['completed'] = []
        if t['due']:
            check(datetime.strptime(t['due'],'%Y-%m-%dT%H:%M').isoformat(timespec='minutes')==t['due'])
        t['act'] = int(p.get('act') or 0) or None
        row = db.execute('SELECT number FROM control_acts WHERE task=?',(t['act'],)).fetchone()
        check(not t['act'] or row,'Акт не найден')
        t['actNumber'] = row[0] if row else ''
        t['cycle'] = field('cycle',10) if 'cycle' in p else t.get('cycle','')
        check(t['cycle'] in INTERVALS)
        if p.get('parent') or t.get('parent'):
            parent = get(db,user,int(t.get('parent') or p['parent']))
            check(parent['owner']==user[0] and parent['state'] in ACTIVE and not parent.get('parent'),
                  'Для подзадачи нужно активное основное поручение')
            check(not t['cycle'] and action=='assign','Назначьте подзадачу без повторения')
            t['parent']=parent['id']
        if action=='assign':
            check(t['assignee'] and t['expected'] and t['due']>now,
                  'Укажите исполнителя, ожидаемый результат и будущий срок по Москве')
            t.update(state='assigned',originalDue=t['due'])
        event['label']='Задача назначена' if action=='assign' else 'Черновик сохранён'
        if action=='template':
            check(not p.get('files') and not p.get('file'),'Шаблон сохраняется без вложений. Уберите файлы.')
            t.update(state='template',due='')
            event['label']='Шаблон сохранён'
    elif action in ('start','progress','submit'):
        check(user[0]==t['assignee'] and state in ('assigned','work','returned'))
        if action=='start':
            check(state=='assigned')
            event['label']='Принято в работу'
        else:
            check(state in ('work','returned'), 'Сначала возьмите поручение в работу')
            items = t.get('checklist', [])
            completed = p.get('completed', t.get('completed', []))
            check(isinstance(completed, list) and len(completed) <= len(items)
                  and all(type(i) is int and 0 <= i < len(items) for i in completed)
                  and len(set(completed)) == len(completed), 'Проверьте отметки чек-листа')
            if items:
                t['completed'] = sorted(completed)
                event['completed'] = t['completed']
                total = len(items)
                check(action != 'submit' or len(completed) == total,
                      'Выполните все пункты чек-листа')
                t['progress'] = checklist_progress(t)
            else:
                t['progress']=int(p.get('progress',0))
                check(0<=t['progress']<=100)
            t['report']=field('report')
            if action=='submit':
                check(t['report'],'Заполните отчёт')
                t.pop('extension',None)
                t['progress']=100
            event.update(label='Отчёт направлен на проверку' if action=='submit' else 'Сохранён прогресс',
                         text=t['report'],progress=t['progress'])
        t['state']='review' if action=='submit' else ('work' if action=='start' else state)
    elif action in ('accept','return'):
        check(manager(user) and t['owner']==user[0] and state=='review')
        comment = field('comment')
        check(action=='accept' or comment,'Для возврата укажите замечания')
        event.update(label='Результат принят' if action=='accept' else 'Возвращено на доработку',text=comment)
        t['state']='done' if action=='accept' else 'returned'
        if action=='accept':
            event['acceptedAt']=int(datetime.now(MSK).timestamp()*1000)
        if action=='return':
            t['progress']=90
            event['progress']=t['progress']
        elif t.get('cycle'):
            repeat_assignment(db,t,now)
    else:
        manage(db,user,t,action,field,event)
    if action in ('accept','cancel'):
        children = db.execute("SELECT details FROM assignments WHERE owner=? AND state NOT IN ('done','cancelled','template')",(user[0],))
        check(not any(json.loads(row[0]).get('parent')==uid for row in children),
              'Сначала завершите или отмените подзадачи')
    if p.get('file') or p.get('files'):
        check(action in ('save','assign','progress','submit','helperReport'))
        files = attach_files(db,uid,p)
        if len(files)==1:
            event.update(files[0])
        else:
            event['files'] = files
    t['history'].append(event)
    details={k:v for k,v in t.items() if k not in ('id','owner','assignee','state','version')}
    db.execute('UPDATE assignments SET assignee=?,state=?,version=version+1,details=? WHERE id=?',
               (t['assignee'],t['state'],json.dumps(details,ensure_ascii=False),uid))
    return dict(id=uid)


def export(db,user,ids):
    book=openpyxl.Workbook()
    sheet=book.active
    sheet.title='Поручения'
    sheet.append(['Номер','Поручение','Постановщик','Ответственный','Срок (МСК)','Статус','Готовность, %','Приоритет','Акт','Отчёт'])
    selected=set(ids)
    for t in registry(db,user)['tasks']:
        if t['id'] not in selected:
            continue
        sheet.append([t['number'],t['title'],t['ownerName'],t['assigneeName'],t['due'].replace('T',' '),
                      STATES[t['state']],t['progress'],t['priority'],t['actNumber'],t['report']])
        for cell in sheet[sheet.max_row]:
            if cell.data_type=='f':
                cell.data_type='s'
    for col,w in zip('ABCDEFGHIJ',[16,48,32,32,22,18,18,18,18,60]):
        sheet.column_dimensions[col].width=w
    sheet.freeze_panes='A2'
    sheet.auto_filter.ref=sheet.dimensions
    out=BytesIO()
    book.save(out)
    return out.getvalue()
