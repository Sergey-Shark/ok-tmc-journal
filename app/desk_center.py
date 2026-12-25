"""Role-scoped inbox and department dashboard data."""
from datetime import datetime
import json

import tracker
import workflow

SCHEMA = """
CREATE TABLE IF NOT EXISTS desk_messages(
 id INTEGER PRIMARY KEY, employee INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
 role TEXT NOT NULL, source TEXT NOT NULL, event TEXT NOT NULL, created TEXT NOT NULL,
 kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, href TEXT NOT NULL,
 seen INTEGER NOT NULL DEFAULT 0, UNIQUE(employee,role,source,event));
CREATE TABLE IF NOT EXISTS desk_archive(
 message INTEGER PRIMARY KEY REFERENCES desk_messages(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS desk_reminders(
 employee INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE, hours TEXT NOT NULL);
"""


def minute(value):
    if not value:
        return ''
    if len(value)==10:
        return value+'T23:59'
    dt=datetime.fromisoformat(value)
    if dt.tzinfo:
        dt=dt.astimezone(tracker.MSK)
    return dt.isoformat(timespec='minutes')


def summary(t):
    history=t['history']
    def times(label):
        return [h['at'] for h in history if h['label']==label]
    sent=times('Отчёт направлен на проверку')
    assigned=times('Задача назначена') or times('Повторное поручение')
    accepted=times('Результат принят')
    return dict(id=t['id'],number=t['number'],title=t['title'],person=t['assignee'],
                name=t['assigneeName'],category=t['category'],state=t['state'],due=t['due'],
                original=t.get('originalDue') or t['due'],start=next(iter(assigned),history[0]['at']),
                sent=sent[-1] if sent else '',accepted=accepted[-1] if accepted else '',
                returns=len(times('Возвращено на доработку')),requests=len(times('Запрошен перенос срока')),
                approved=len(times('Перенос согласован')),moves=t.get('transfers',0))


def center(db,user,payload,review=False):
    uid,_,role=user
    tracker.check(isinstance(payload,dict) and payload.get('user')==uid,'Обновите страницу после смены сотрудника')
    lead=tracker.manager(user)
    if 'hours' in payload:
        hours=payload['hours']
        tracker.check(isinstance(hours,list) and all(type(h) is int and h in (1,3,24) for h in hours))
        db.execute('INSERT OR REPLACE INTO desk_reminders VALUES (?,?)',(uid,json.dumps(sorted(set(hours)))))
    pref=db.execute('SELECT hours FROM desk_reminders WHERE employee=?',(uid,)).fetchone()
    hours=json.loads(pref[0]) if pref else [1,3,24]
    now=tracker.clock()
    flow=workflow.list_tasks(db,user,review_session=review)
    dashboard=lead and payload.get('dashboard') is True
    events=[]
    visible=set()
    participants={}
    decisions=set()
    work=[]
    stats=[]
    owned=[]
    finished=[]
    staff=tracker.staff(db) if dashboard else []
    people={p['id']:p for p in staff if p['id']}
    names={}
    for emp in flow['employees']:
        names.setdefault(workflow.employee_name_key(emp['name']),[]).append(emp['id'])
    def person(name):
        ids=names.get(workflow.employee_name_key(name),[])
        return ids[0] if len(ids)==1 else None

    def add(source,event,kind,title,detail,href,at=None):
        visible.add(source)
        events.append((uid,role,source,event,minute(at) or now,kind,title,detail,href))

    def item(source,kind,title,href,owner,due='',label='',notify=True,*,repeat=False,scheduled=True):
        date_only=bool(due and len(due)==10)
        due=minute(due)
        if dashboard:
            work.append(dict(kind=kind,title=title,href=href,person=owner,due=due,label=label,
                             dateOnly=date_only,repeat=repeat,scheduled=scheduled))
        if not notify:
            return
        visible.add(source)
        if not due:
            return
        left=(datetime.fromisoformat(due)-datetime.fromisoformat(now)).total_seconds()
        threshold=next((h for h in hours if left<=h*3600),None)
        if left<0 or threshold:
            text='Просрочено' if left<0 else f'До срока не более {threshold} ч'
            add(source,f'{due}:{text}','Просрочено' if left<0 else 'Напоминания',title,
                text+' · '+datetime.fromisoformat(due).strftime('%d.%m.%Y %H:%M')+' МСК',href)

    if role in ('admin','head','inspector','engineer'):
        for t in tracker.registry(db,user)['tasks']:
            if t['state'] in ('draft','template'):
                continue
            key=f"t{t['id']}"
            visible.add(key)
            title=t['number']+' · '+t['title']
            href=f"#tracker/{t['id']}"
            if dashboard and t['state']!='cancelled':
                stats.append(summary(t))
                if t["owner"]==uid:
                    owned.append(href)
            if t['state'] in tracker.ACTIVE:
                item(key,'Поручения',title,href,t['assignee'],t['due'],tracker.STATES[t['state']])
            elif t['state']=='review':
                item(key,'Проверки отчётов',title,href,t['owner'],label='На проверке')
            participants[key]=' '.join(filter(None,[t['ownerName'],t['assigneeName'],t.get('helperName')]))
            pending=('Отчёт направлен на проверку' if t['state']=='review' else
                     'Запрошен перенос срока' if t.get('extension') and t['state'] in tracker.ACTIVE else None)
            if pending and lead and uid==t['owner']:
                for n in reversed(range(len(t['history']))):
                    if t['history'][n]['label']==pending:
                        decisions.add((key,str(n)))
                        break
            for n,h in enumerate(t['history']):
                if h.get('actor')==uid or h['label'] in ('Черновик сохранён','Сохранён прогресс'):
                    continue
                kind='Комментарии' if h.get('kind')=='comment' else (
                    'Согласования' if h['label'] in ('Запрошен перенос срока','Отчёт направлен на проверку') else 'Поручения')
                label=h['label']
                if label=='Запрошен перенос срока' and (key,str(n)) in decisions:
                    label='Согласуйте перенос'
                add(key,str(n),kind,title,label+' · '+h['author']+' '+h.get('text','')[:160],href,h['at'])

    for r in flow['requests']:
        own=r['owner']==uid
        if not own and not (lead or role=='engineer'):
            continue
        key=f"r{r['id']}"
        visible.add(key)
        stage=r['stage']
        if stage=='draft' or (not own and stage not in ('submitted','assigning')):
            continue
        title=f"Заявка № {r['id']} · {r['author']}"
        href=f"#requests/{r['id']}"
        labels=dict(submitted='На рассмотрении',assigning='Назначить контролёра',returned='Возвращена',
                    in_progress='Проверяется',awaiting_decision='Ожидает решения',closed='Закрыта')
        event=stage+str(r.get('review_note',''))
        if stage in ('submitted','assigning') and (lead or role=='engineer'):
            decisions.add((key,event))
        add(key,event,'Заявки',title,labels.get(stage,stage),href)
        if stage in ('submitted','assigning','returned'):
            item(key,'Заявки',title,href,r['owner'] if stage=='returned' else None,r['due'],labels[stage])

    # A repeat inspection already has a dated task. Do not schedule the parent act twice.
    repeats={t['id'] for t in flow['tasks'] if t.get('repeat') and not t['card']}
    for t in flow['tasks'] if role!='planner' else []:
        tid=t['id']
        product=t['fields'].get('product','')
        key=f'w{tid}'
        href=f'#workflow/{tid}'
        if dashboard and t.get('card') and t['card'].get('date'):
            finished.append(dict(person=t.get('inspector_id') or t['assignee'],date=t['card']['date'][:10],
                                 href=href,title=f'Карта по заданию № {tid} · {product}'))
        if lead or uid in (t['assignee'],t['creator_id']):
            visible.add(key)
            participants[key]=t['creator']+' '+t['assignee_name']
            if not t['card']:
                title=f'Задание № {tid} · {product}'
                item(key,'Задания ОТК',title,href,t['assignee'],t['due'],t['assignee_name'],repeat=bool(t.get('repeat')))
                add(key,str(t['assignee']),'Задания ОТК',title,t['assignee_name'],href)
        act=t.get('act')
        key=f'a{tid}'
        if not act:
            if (t['card'] or {}).get('np') and not t.get('repeat') and (lead or 'engineer' in flow['grants']):
                item(key,'Акты',product,href+'/act',None,label='Требуется акт')
                decisions.add((key,'new'))
                add(key,'new','Акты',product,'Требуется оформить акт',href+'/act')
            continue
        route=act.get('route') or {}
        participants[key]=' '.join(filter(None,[act.get('author'),t['assignee_name'],*route.get('owners',[])]))
        title=act['number']+' · '+product
        href=f'#controlActs/{tid}'
        for i,note in enumerate(route.get('notices',[])):
            add(key,'note'+str(i),'Акты',title,note,href)
        if lead or uid==t['assignee'] or any(m['owner']==uid for m in act['measures']):
            visible.add(key)
        if dashboard:
            for m in act['measures']:
                if m['completed']:
                    finished.append(dict(person=m['owner'],date=m['completed'][:10],href=href,
                                         title=act['number']+' · '+m['description']))
        if act['status']!='open':
            continue
        measures=[m for m in act['measures'] if not m['completed']]
        for m in measures:
            if lead or m['owner']==uid:
                source=f"m{m['id']}"
                visible.add(source)
                participants[source]=m['name']
                item(source,'Мероприятия',title,href,m['owner'],m['due'],m['description'])
                add(source,str(m['owner']),'Мероприятия',title,m['description'],href)
        assigned=any(o['target']!='amend' for o in route.get('options',[]))
        if not lead and not assigned:
            continue
        if not route and measures:
            continue
        stage=route.get('label') or (act['history'][-1]['action'] if act['history'] else 'Рассмотреть акт')
        owners=route.get('owners') or []
        responsible=person(owners[0]) if len(owners)==1 else None
        if route.get('stage')=='await_actions' and measures:
            continue
        duplicate=route.get('stage')=='inspection' and route.get('rechecks') and route['rechecks'][-1]['task'] in repeats
        item(key,'Акты',title,href,responsible,route.get('due'),stage,scheduled=not duplicate)
        event=stage+str(len(route.get('events',[])))
        if assigned or (lead and not route):
            decisions.add((key,event))
        add(key,event,'Согласования' if assigned or route.get('index')==4 else 'Акты',
            title,stage,href)

    if dashboard:
        involved={x['person'] for x in work+stats+finished}
        for emp in flow['employees']:
            if emp['id'] not in people and (emp['id'] in involved or emp['role'] in ('head','engineer','inspector')):
                people[emp['id']]=dict(id=emp['id'],name=emp['name'],position=workflow.ROLES[emp['role']])
    query='SELECT id,source,event,created,kind,title,detail,href,seen FROM desk_messages WHERE employee=? AND role=?'
    existing=db.execute(query,(uid,role)).fetchall()
    known={(r[1],r[2]) for r in existing}
    fresh=[r for r in events if (r[2],r[3]) not in known]
    if fresh:
        db.executemany('INSERT OR IGNORE INTO desk_messages(employee,role,source,event,created,kind,title,detail,href) VALUES (?,?,?,?,?,?,?,?,?)',fresh)
    mark=payload.get('read',[])
    tracker.check(isinstance(mark,list) and all(type(i) is int for i in mark))
    if fresh:
        existing=db.execute(query,(uid,role)).fetchall()
    allowed={r[0] for r in existing if r[1] in visible}
    mark=allowed.intersection(mark)
    if 'archive' in payload:
        i=payload['archive']
        tracker.check(type(i) is int and i in allowed and type(payload.get('archived')) is bool,
                      'Уведомление недоступно')
        if payload['archived']:
            db.execute('INSERT OR IGNORE INTO desk_archive VALUES (?)',(i,))
            mark.add(i)
        else:
            db.execute('DELETE FROM desk_archive WHERE message=?',(i,))
    if mark:
        db.executemany('UPDATE desk_messages SET seen=1 WHERE employee=? AND role=? AND id=?',[(uid,role,i) for i in mark])
    archived={r[0] for r in db.execute("""SELECT message FROM desk_archive JOIN desk_messages ON message=id
                                         WHERE employee=? AND role=?""",(uid,role))}
    messages=[]
    for i,source,event,at,k,title,detail,href,seen in existing:
        if source not in visible:
            continue
        decision=(source,event) in decisions
        if not decision and detail.startswith('Согласуйте перенос · '):
            detail=detail.replace('Согласуйте перенос','Запрошен перенос срока',1)
        messages.append(dict(id=i,at=at,kind=k,title=title,detail=detail,href=href,read=bool(seen or i in mark),
                             archived=i in archived,decision=decision,participants=participants.get(source,'')))
    messages.sort(key=lambda m:(m['at'],m['id']),reverse=True)
    return dict(user=uid,now=now,hours=hours,messages=messages,people=list(people.values()),work=work,stats=stats,owned=owned,finished=finished)
