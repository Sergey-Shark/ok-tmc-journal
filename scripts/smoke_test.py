"""Verify the journal with synthetic data, independently of any working database."""

import io
import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen

import openpyxl

from manage import Maintenance, next_version, write_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import server
import staff_directory
import workflow
from browser_print import printable_pages
from print_forms import render_pdf
from print_labels import render_labels
from reportlab.lib.pagesizes import A4, landscape


class JournalSmokeTest(unittest.TestCase):
    def test_otk_deputy(self):
        import tracker
        name = 'Дымин Максим Сергеевич'
        with tempfile.TemporaryDirectory() as temp, patch.object(server,'DB',Path(temp)/'demo.sqlite3'):
            server.initialize()
            with server.database() as db:
                workflow.create_user(db,'test-otk',name,'engineer','Test-only-password')
                uid,role = db.execute("SELECT id,role FROM employees WHERE login='test-otk'").fetchone()
                self.assertEqual(role,'head')
                server.create_review_users(db,'Test-only-password')
                owner = db.execute("SELECT id,name,role FROM employees WHERE login='review-head'").fetchone()
                db.execute("DELETE FROM meta WHERE key='otk_deputy_13'")
                db.execute("UPDATE employees SET role='engineer' WHERE id=?",(uid,))
                db.execute("INSERT OR REPLACE INTO act_people VALUES (?,?)",
                           (uid,json.dumps(dict(roles=['engineer','executor']))))
                fields = dict(action='assign',title='Проверка',expected='Протокол',due='2099-12-01T10:00')
                db.commit()
                task = tracker.change(db,owner,dict(fields,user=owner[0],assignee=uid))['id']
            server.initialize()
            server.initialize()
            with server.database() as db:
                user = db.execute("SELECT id,name,role FROM employees WHERE login='test-otk'").fetchone()
                self.assertEqual(user,(uid,name,'head'))
                desk = workflow.list_tasks(db,user)
                self.assertEqual(desk['user']['position'],'Заместитель начальника ОТК')
                self.assertEqual(set(desk['grants']),{'head','executor'})
                self.assertTrue(tracker.registry(db,user)['lead'])
                tracker.change(db,user,dict(user=uid,action='start',id=task,version=1))
                db.commit()
                tracker.change(db,user,dict(fields,user=uid,assignee=owner[0]))
                route = workflow.act_route.new('КиГО',workflow.WorkflowError)
                route['stage']='final'
                view = workflow.act_route.view(route,user,workflow.ROLES,workflow.DECISIONS,
                                               set(desk['grants']),{},desk['today'])
                self.assertTrue(any(o['target']=='done' for o in view['options']))

    def test_tracker_roundtrip(self):
        import tracker
        with tempfile.TemporaryDirectory() as temp, patch.object(server,'DB',Path(temp)/'tracker.sqlite3'):
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                users={login:(uid,name,role) for login,uid,name,role in
                       db.execute("SELECT login,id,name,role FROM employees")}
            head,worker,other=[users['review-'+key] for key in ('head','engineer','inspector')]

            def write(actor,action,**kw):
                with server.database() as db:
                    return tracker.change(db,actor,dict(user=actor[0],action=action,**kw))['id']

            def read(actor):
                with server.database() as db:
                    return tracker.registry(db,actor)['tasks']

            fields=dict(title='=1+2',expected='Замер',assignee=worker[0],due='2099-12-01T10:00')
            with self.assertRaises(workflow.WorkflowError):
                write(worker,'assign',**fields)
            uid=write(head,'save',**fields)
            self.assertFalse(read(worker))
            write(head,'assign',id=uid,version=1,**fields)
            self.assertFalse(read(other))
            with self.assertRaises(workflow.WorkflowError):
                write(other,'submit',id=uid,version=2,report='Попытка')
            for action in ('progress','submit'):
                with self.assertRaises(workflow.WorkflowError):
                    write(worker,action,id=uid,version=2,report='До приёма')
            write(worker,'start',id=uid,version=2)
            write(worker,'progress',id=uid,version=3,progress=100,report='Черновик')
            self.assertEqual(read(worker)[0]['state'],'work')
            with self.assertRaises(workflow.WorkflowError):
                write(worker,'submit',id=uid,version=3,report='Старая вкладка')
            write(worker,'submit',id=uid,version=4,report='Проверено',filename='факт.pdf',file='YWJj')
            with self.assertRaises(workflow.WorkflowError):
                write(head,'return',id=uid,version=5,comment='  ')
            with self.assertRaises(workflow.WorkflowError):
                write(worker,'accept',id=uid,version=5)
            write(head,'return',id=uid,version=5,comment='Указать результат')
            write(worker,'submit',id=uid,version=6,report='0,32')
            write(head,'accept',id=uid,version=7)
            server.initialize()
            task=read(head)[0]
            self.assertEqual((task['state'],task['report'],len(task['history'])),('done','0,32',8))
            with server.database() as db:
                file_id=task['history'][4]['file']
                self.assertEqual(tracker.attachment(db,head,uid,file_id),('факт.pdf',b'abc'))
                with self.assertRaises(workflow.WorkflowError):
                    tracker.attachment(db,other,uid,file_id)
                sheet=openpyxl.load_workbook(io.BytesIO(tracker.export(db,head,[uid]))).active
                self.assertEqual(sheet['B2'].data_type,'s')
                self.assertEqual(sheet['F2'].value,'Принята')
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(),[])

            uid=write(head,'assign',helper=other[0],**fields)
            write(other,'comment',id=uid,version=1,comment='Замер выполнен')
            write(worker,'start',id=uid,version=1)
            write(head,'comment',id=uid,version=2,comment='Приложите протокол')
            with self.assertRaises(workflow.WorkflowError):
                write(worker,'comment',id=uid,version=2,comment='  ')
            files=[dict(filename='акт.pdf',file='YWJj'),dict(filename='фото.jpg',file='ZA==')]
            with self.assertRaises(workflow.WorkflowError):
                write(worker,'progress',id=uid,version=2,files=files+[dict(filename='bad.exe',file='ZA==')])
            with server.database() as db:
                self.assertEqual(db.execute('SELECT count(*) FROM assignment_files WHERE assignment=?',(uid,)).fetchone()[0],0)
            write(worker,'progress',id=uid,version=2,progress=45,files=files)
            write(worker,'submit',id=uid,version=3,report='Готово')
            write(head,'return',id=uid,version=4,comment='Уточнить')
            task=read(worker)[0]
            self.assertEqual((task['state'],task['progress'],task['report']),('returned',90,'Готово'))
            self.assertEqual([h['progress'] for h in task['history'][-2:]],[100,90])
            write(worker,'progress',id=uid,version=5,progress=80)
            server.initialize()
            task=read(other)[0]
            self.assertEqual((task['state'],task['progress']),('returned',80))
            self.assertEqual([h['text'] for h in task['history'] if h.get('kind')=='comment'],
                             ['Замер выполнен','Приложите протокол'])
            with server.database() as db:
                self.assertEqual([tracker.attachment(db,other,uid,f['file']) for f in task['history'][4]['files']],
                                 [('акт.pdf',b'abc'),('фото.jpg',b'd')])
            write(worker,'submit',id=uid,version=6,report='Уточнено')
            self.assertEqual(read(head)[0]['progress'],100)
            write(head,'return',id=uid,version=7,comment='Дополнить')
            self.assertEqual(read(worker)[0]['progress'],90)
            write(worker,'submit',id=uid,version=8,report='Дополнено',progress=90)
            write(head,'accept',id=uid,version=9)
            task=read(head)[0]
            self.assertEqual((task['state'],task['progress']),('done',100))
            self.assertEqual([h['progress'] for h in task['history'][-4:-1]],[100,90,100])
            with self.assertRaises(workflow.WorkflowError):
                write(other,'comment',id=uid,version=10,comment='После закрытия')

    def test_assignment_checklist(self):
        import tracker
        with tempfile.TemporaryDirectory() as temp, patch.object(server,'DB',Path(temp)/'tasks.sqlite3'):
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                users={login:(uid,name,role) for login,uid,name,role in
                       db.execute("SELECT login,id,name,role FROM employees")}
            owner,worker,helper=[users['review-'+r] for r in ('head','engineer','inspector')]
            def change(user,action,**kw):
                with server.database() as db:
                    return tracker.change(db,user,dict(user=user[0],action=action,**kw))['id']
            def task():
                with server.database() as db:
                    return tracker.get(db,helper,uid)
            fields=dict(title='Проверка',assignee=worker[0],helper=helper[0],expected='Акт',due='2099-12-01T10:00')
            uid=change(owner,'save',checklist=' Замер  \n\n Протокол ',**fields)
            change(owner,'assign',id=uid,version=1,**fields)
            self.assertEqual(task()['checklist'],['Замер','Протокол'])
            change(worker,'start',id=uid,version=2)
            for invalid in [[-1],[2],[True],[0,0],'1',None]:
                with self.assertRaises(workflow.WorkflowError):
                    change(worker,'progress',id=uid,version=3,completed=invalid)
            with self.assertRaises(workflow.WorkflowError):
                change(helper,'progress',id=uid,version=3,completed=[1])
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'progress',id=uid,version=3,checklist='Другой пункт')
            change(worker,'progress',id=uid,version=3,completed=[0],progress=40)
            self.assertEqual((task()['completed'],task()['progress']),([0],50))
            with self.assertRaisesRegex(workflow.WorkflowError,'все пункты'):
                change(worker,'submit',id=uid,version=4,report='Замер',progress=100)
            change(worker,'progress',id=uid,version=4,completed=[])
            self.assertEqual(task()['progress'],0)
            change(worker,'submit',id=uid,version=5,report='Замер',completed=[0,1])
            change(owner,'return',id=uid,version=6,comment='Приложить протокол')
            self.assertEqual(task()['progress'],90)
            change(worker,'progress',id=uid,version=7,completed=[0])
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'submit',id=uid,version=8,report='Замер')
            change(worker,'submit',id=uid,version=8,completed=[0,1],report='Протокол')
            self.assertEqual(task()['progress'],100)
            change(owner,'accept',id=uid,version=9)
            self.assertEqual(task()['completed'],[0,1])
            self.assertEqual([e['completed'] for e in task()['history'] if 'completed' in e],[[0],[],[0,1],[0],[0,1]])

    def test_assignment_management(self):
        import tracker
        with tempfile.TemporaryDirectory() as temp, patch.object(server,'DB',Path(temp)/'tasks.sqlite3'):
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                users={login:(uid,name,role) for login,uid,name,role in
                       db.execute("SELECT login,id,name,role FROM employees")}
            owner,worker,helper=[users['review-'+r] for r in ('head','engineer','inspector')]
            def task(uid):
                with server.database() as db:
                    return tracker.get(db,owner,uid)
            def change(user,action,uid=None,**kw):
                version=task(uid)['version'] if uid else None
                with server.database() as db:
                    return tracker.change(db,user,dict(user=user[0],action=action,id=uid,version=version,**kw))['id']
            fields=dict(title='Проверка',assignee=worker[0],expected='Акт',due='2099-01-31T10:00')
            template=change(owner,'template',**fields)
            with server.database() as db:
                self.assertNotIn(template,[t['id'] for t in tracker.registry(db,worker)['tasks']])
            uid=change(owner,'assign',helper=helper[0],cycle='month',**fields)
            child=change(owner,'assign',parent=uid,**fields)
            with self.assertRaises(workflow.WorkflowError):
                change(owner,'cancel',uid,reason='Остановка')
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'helperReport',uid,helperText='Нет прав')
            change(helper,'helperReport',uid,helperText='Замеры')
            change(worker,'requestDue',uid,newDue='2099-02-02T10:00',reason='Замеры')
            self.assertEqual(task(uid)['due'],fields['due'])
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'approveDue',uid)
            change(owner,'rejectDue',uid,reason='Срок обязателен')
            change(worker,'requestDue',uid,newDue='2099-02-02T10:00',reason='Замеры')
            change(owner,'approveDue',uid,newDue='2099-02-03T10:00')
            self.assertEqual(task(uid)['originalDue'],fields['due'])
            self.assertEqual(task(uid)['transfers'],1)
            change(owner,'pause',child,reason='Перерыв')
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'start',child)
            change(owner,'resume',child)
            change(owner,'reassign',child,newPerson=str(helper[0]),reason='Замена')
            with self.assertRaises(workflow.WorkflowError):
                change(worker,'start',child)
            change(helper,'start',child)
            change(owner,'cancel',child,reason='Отмена')
            change(worker,'start',uid)
            change(worker,'submit',uid,report='Акт готов')
            change(owner,'accept',uid)
            following=task(uid)['following']
            self.assertEqual(task(following)['due'],'2099-03-03T10:00')
            self.assertEqual(task(following)['progress'],0)
            self.assertEqual(task(following)['previous'],uid)
            with self.assertRaises(workflow.WorkflowError):
                change(owner,'accept',uid)
            change(owner,'stopCycle',following)
            self.assertFalse(task(following)['cycle'])

    def test_assignment_intervals(self):
        from tracker import next_deadline
        self.assertEqual(next_deadline('2028-01-31T10:00','month','2028-02-01T10:00',31),'2028-02-29T10:00')
        self.assertEqual(next_deadline('2028-02-29T10:00','month','2028-02-29T10:00',31),'2028-03-31T10:00')
        self.assertEqual(next_deadline('2028-01-01T10:00','week','2028-01-15T10:00',1),'2028-01-22T10:00')
        self.assertEqual(next_deadline('2028-01-01T10:00','day','2028-01-15T09:00',1),'2028-01-15T10:00')

    def test_desk_center(self):
        import desk_center
        import tracker
        with tempfile.TemporaryDirectory() as temp, patch.object(server,'DB',Path(temp)/'desk.sqlite3'):
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                users={login:(uid,name,role) for login,uid,name,role in
                       db.execute("SELECT login,id,name,role FROM employees")}
            owner,worker,outsider=[users['review-'+r] for r in ('head','engineer','inspector')]
            def center(user,at='2099-01-03T08:00',**args):
                with server.database() as db, patch.object(tracker,'clock',return_value=at):
                    return desk_center.center(db,user,dict(user=user[0],dashboard=True,**args))
            def change(user,action,at='2099-01-01T10:00',**kw):
                with server.database() as db, patch.object(tracker,'clock',return_value=at):
                    return tracker.change(db,user,dict(action=action,user=user[0],**kw))['id']
            uid=change(owner,'assign',title='Замеры',expected='Акт',assignee=worker[0],due='2099-01-03T10:00')
            head=center(owner)
            self.assertEqual(len(head['work']),1)
            self.assertEqual(head['work'][0]['person'],worker[0])
            self.assertTrue(head['people'])
            self.assertTrue(head['work'][0]['scheduled'])
            self.assertFalse(head['work'][0]['dateOnly'])
            common=dict(fields={'product':'Фланец'},assignee=worker[0],assignee_name=worker[1],
                        creator_id=owner[0],creator=owner[1],due='2099-01-04')
            route=dict(stage='inspection',rechecks=[dict(task=42)],due=common['due'],label='Повторный контроль')
            act=dict(number='ОК-1',route=route,status='open',measures=[])
            tasks=[dict(common,id=41,card={'np':1},act=act),dict(common,id=42,card=None,repeat={'parent':41})]
            with patch.object(workflow,'list_tasks',return_value=dict(employees=[],requests=[],tasks=tasks)):
                calendar=[w for w in center(owner)['work'] if w['scheduled'] and w['dateOnly']]
                self.assertEqual([(w['href'],w['repeat']) for w in calendar],[('#workflow/42',True)])
            self.assertEqual(center(outsider)['messages'],[])
            first=center(worker)
            self.assertFalse(first['work'] or first['people'] or first['stats'])
            self.assertEqual(len(first['messages']),2)
            self.assertIn('3 ч',next(m['detail'] for m in first['messages'] if m['kind']=='Напоминания'))
            ids=[m['id'] for m in first['messages']]
            self.assertEqual([m['id'] for m in center(worker)['messages']],ids)
            self.assertIn(worker[1],first['messages'][0]['participants'])
            with self.assertRaises(workflow.WorkflowError):
                center(owner,archive=ids[0],archived=True)
            center(worker,archive=ids[0],archived=True)
            saved=center(worker)['messages']
            self.assertTrue(saved[0]['archived'] and saved[0]['read'])
            self.assertFalse(saved[1]['archived'] or saved[1]['read'])
            self.assertFalse(center(worker,archive=ids[0],archived=False)['messages'][0]['archived'])
            self.assertTrue(all(m['read'] for m in center(worker,read=ids)['messages']))
            center(worker,read=[m['id'] for m in head['messages']],hours=[1])
            self.assertFalse(any(m['read'] for m in center(owner)['messages']))
            self.assertEqual(center(worker)['hours'],[1])
            self.assertEqual(len(center(worker,'2099-01-03T09:30')['messages']),3)
            self.assertEqual(center(worker,'2099-01-03T10:10')['messages'][0]['kind'],'Просрочено')
            with self.assertRaises(workflow.WorkflowError):
                center(worker,hours=[25])
            change(worker,'start',id=uid,version=1)
            change(worker,'requestDue',id=uid,version=2,newDue='2099-01-04T10:00',reason='Замеры')
            self.assertEqual(sum(m['decision'] for m in center(owner)['messages']),1)
            change(owner,'approveDue',id=uid,version=3)
            self.assertFalse(any(m['decision'] for m in center(owner)['messages']))
            change(worker,'submit',at='2099-01-03T11:00',id=uid,version=4,report='Акт')
            self.assertEqual(sum(m['decision'] for m in center(owner)['messages']),1)
            change(owner,'accept',at='2099-01-05T11:00',id=uid,version=5)
            closed=center(owner,'2099-01-05T12:00')
            self.assertFalse(closed['work'] or any(m['decision'] for m in closed['messages']))
            task=closed['stats'][0]
            self.assertTrue(task['original']<task['sent']<task['due']<task['accepted'])
            self.assertEqual((task['requests'],task['approved']),(1,1))
            self.assertEqual(desk_center.minute('2099-01-01'),'2099-01-01T23:59')

    def test_release_numbering(self):
        for current, expected in [('0.9.0','0.10.0'), ('0.10.0','1.0.0'), ('0.12.0','1.0.0'),
                                  ('1.0.0','1.1.0'), ('1.9.0','1.10.0'), ('1.10.0','2.0.0')]:
            self.assertEqual(next_version(current), expected)

    def test_assignment_to_directory_employee_before_login_is_created(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'directory-assignment.sqlite3'
            server.initialize()
            with server.database() as connection:
                workflow.create_user(connection,'foreman','Щукин Владимир Леонидович','production','Test-only-password')
                workflow.create_user(connection,'engineer','Инженер','engineer','Test-only-password')
                name = staff_directory.save(connection,{'directory':'otk','name':'Учебный Контролёр ОТК'})
                directory_id = connection.execute('SELECT id FROM staff_directory WHERE name=?',(name,)).fetchone()[0]
            engineer = (2,'Инженер','engineer')
            payload = dict(due='2026-12-15',items=[dict(product='Деталь',operation_no='025',quantity=3)])
            with server.database() as connection:
                request = workflow.mutate_request(connection,(1,'Щукин Владимир Леонидович','production'),'submit',None,payload)['id']
            with server.database() as connection:
                workflow.mutate_request(connection,engineer,'accept',request,{})
                item_id = connection.execute('SELECT id FROM control_request_items WHERE request=?',(request,)).fetchone()[0]
                connection.execute("UPDATE control_request_items SET data=json_set(data,'$.control_no','130; 145') WHERE id=?",(item_id,))
            task = dict(directory_assignee=directory_id,item=item_id,due=payload['due'],check_quantity=1)
            with self.assertRaisesRegex(workflow.WorkflowError, 'из заявки'), server.database() as connection:
                workflow.mutate(connection,engineer,'task',None,dict(task,control_no='170'))
            for number in ('130','145'):
                with server.database() as connection:
                    workflow.mutate(connection,engineer,'task',None,dict(task,control_no=number))
            with server.database() as connection:
                listing = workflow.list_tasks(connection,engineer)
                self.assertEqual([entry['fields']['control_no'] for entry in listing['tasks']],['145','130'])
                self.assertEqual(len({entry['assignee'] for entry in listing['tasks']}),1)
                self.assertTrue(all(entry['assignee_name']==name for entry in listing['tasks']))
                self.assertNotIn(name,[person['name'] for person in listing['employees']])
                employee_id = listing['tasks'][0]['assignee']
                pending_login = connection.execute('SELECT login FROM employees WHERE id=?',(employee_id,)).fetchone()[0]
            with server.database() as connection:
                self.assertEqual(workflow.authenticate(connection,dict(login=pending_login,password='Test-only-password'))[2],401)
            with server.database() as connection:
                workflow.create_user(connection,'test-inspector',name,'inspector','Test-only-password')
            with server.database() as connection:
                token,_,status = workflow.authenticate(connection,dict(login='test-inspector',password='Test-only-password'))
                self.assertEqual(status,200)
                self.assertEqual(workflow.signed_in(connection,'ok_session='+token)[0],employee_id)

    def test_head_previous_login(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'desk.sqlite3'
            server.initialize()
            credentials = dict(login='manager', password='Test-only-password')
            with server.database() as db:
                workflow.create_user(db,'manager','Начальник','head',credentials['password'])
            for at,password,status,previous in [(100,credentials['password'],200,None),
                                                (200,'incorrect',401,None),
                                                (300,credentials['password'],200,100)]:
                with server.database() as db, patch.object(workflow,'now',return_value=at):
                    token,_,result = workflow.authenticate(db,dict(credentials,password=password))
                    self.assertEqual(result,status)
                    if token:
                        user = workflow.signed_in(db,'ok_session='+token)
                        for _ in range(2):
                            self.assertEqual(workflow.list_tasks(db,user)['previous_login'],previous)

    def test_import_read_save_and_export(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'test.sqlite3'
            source = Path(temp) / 'sample.xlsx'
            book = openpyxl.Workbook()
            sheet = book.active
            sheet.title = 'Журнал ОК'
            headers = [f'Колонка {i}' for i in range(54)]
            headers[1], headers[20] = 'Дата контроля', 'Количество НП'
            sheet.append(headers)
            row = [''] * 54
            row[:3] = [1, '2026-01-12', 'Тестовое изделие']
            row[13] = '5; 035; 35; 40, 55; 40, 99; 0100; 00101'
            row[18:21] = [10, 4, 1]
            sheet.append(row)
            book.save(source)
            self.assertTrue(server.initialize(source))
            with ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
                worker = threading.Thread(target=http.serve_forever)
                worker.start()
                base = 'http://127.0.0.1:' + str(http.server_address[1])
                try:
                    with urlopen(base + '/api/data', timeout=5) as response:
                        payload = json.load(response)
                    self.assertEqual(len(payload['records']), 1)
                    self.assertEqual(payload['production_catalog']['operation_no'], ['005','035','040','055','099','100','101'])
                    staff = {group['key']:group['people'] for group in payload['staff_directory']}
                    self.assertEqual(len(staff['otk']), 8)
                    self.assertEqual([(v['name'],v['position'],v['department']) for v in staff['supply']],
                                     [('Малкина Оксана Викторовна','Главный специалист УМТСиК','УМТСиК')])
                    entry = staff['otk'][0]
                    saved = Request(base + '/api/staff-directory', data=json.dumps({
                        'directory':'otk', 'id':entry['id'], 'name':entry['name'], 'position':'Проверочная должность',
                    }).encode())
                    with urlopen(saved, timeout=5) as response:
                        self.assertTrue(json.load(response)['ok'])
                    server.initialize()
                    staff = next(group for group in server.load(include_catalog=True)['staff_directory'] if group['key']=='otk')
                    self.assertEqual(len(staff['people']), 8)
                    self.assertEqual(next(person for person in staff['people'] if person['id']==entry['id'])['position'],
                                     'Проверочная должность')
                    self.assertEqual(payload.get('version'), getattr(server, 'VERSION', {}).get('version'))
                    id_, *record = payload['records'][0]
                    record[2] = 'Проверено повторно'
                    request = Request(f'{base}/api/records/{id_}', data=json.dumps(record).encode())
                    with urlopen(request, timeout=5) as response:
                        self.assertTrue(json.load(response)['ok'])
                    export = Request(base + '/api/export', data=json.dumps({'ids': [id_]}).encode())
                    with urlopen(export, timeout=5) as response:
                        output = openpyxl.load_workbook(io.BytesIO(response.read()), read_only=True)
                    try:
                        rows = list(output['Журнал ОК'].values)
                        self.assertEqual(len(rows), 2)
                        self.assertEqual(rows[1][2], 'Проверено повторно')
                    finally:
                        output.close()
                finally:
                    http.shutdown()
                    worker.join()


    def test_request_author_permissions(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'request-permissions.sqlite3'
            server.initialize()
            with server.database() as db:
                workflow.create_user(db,'supply','Специалист УМТСиК','planner','Test-only-password')
                workflow.create_user(db,'shift','Начальник смены','production','Test-only-password')
                users = db.execute("SELECT id,name,role FROM employees WHERE login IN ('supply','shift')").fetchall()
                self.assertEqual(len(users),2)
                drafts = [(user,db.execute("INSERT INTO control_requests(created_by,due,state,note) "
                          "VALUES (?,'2026-12-10','draft','Исходная')",(user[0],)).lastrowid) for user in users]
            data = dict(due='2026-12-10',items=[dict(product='Фланец',quantity=1,operation_no='025')])
            for user,draft in drafts:
                for action in ('save','submit'):
                    for request_id in (None,draft):
                        with self.assertRaises(workflow.WorkflowError) as error, server.database() as db:
                            workflow.mutate_request(db,user,action,request_id,data)
                        self.assertEqual(error.exception.status,403)
                with server.database() as db:
                    row = db.execute('SELECT created_by,state,note FROM control_requests WHERE id=?',(draft,)).fetchone()
                    self.assertEqual(tuple(row),(user[0],'draft','Исходная'))

    def test_control_workflow_and_template_mapping(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'workflow.sqlite3'
            server.initialize()
            with server.database() as connection:
                for login, name, role in [('foreman','Щукин Владимир Леонидович','production'),('inspector','Контролёр','inspector'),
                                          ('head','Начальник','head'),('engineer','Инженер','engineer')]:
                    workflow.create_user(connection,login,name,role,'Test-only-password')
            with self.assertRaises(sqlite3.ProgrammingError):
                connection.execute('SELECT 1')

            def action(user, operation, task, data):
                with server.database() as connection:
                    return workflow.mutate(connection,user,operation,task,data)

            def request_action(user, operation, request_id, data):
                with server.database() as connection:
                    return workflow.mutate_request(connection,user,operation,request_id,data)

            def state(request_id):
                with server.database() as connection:
                    data = workflow.list_tasks(connection,foreman)
                return next(request for request in data['requests'] if request['id']==request_id)

            foreman, inspector, head = (1,'Щукин Владимир Леонидович','production'), (2,'Контролёр','inspector'), (3,'Начальник','head')
            due = '2026-12-10'
            details = dict(due=due,note='',items=[
                dict(product='Деталь',designation='ДСЕ-1',operation='Токарная',operation_no='25',quantity=3,
                     control_no='015',standard='Учебная КД ДСЕ-1'),
                dict(product='Годная деталь',operation_no='30',quantity=3)
            ])
            with self.assertRaisesRegex(workflow.WorkflowError, 'один номер'):
                request_action(foreman,'submit',None,dict(details,items=[dict(details['items'][0],operation_no='25; 30')]))
            with self.assertRaisesRegex(workflow.WorkflowError, 'номер контрольной операции'):
                request_action(foreman,'submit',None,dict(details,items=[dict(details['items'][0],control_no='130; 145')]))
            self.assertEqual(workflow.control_operation_number('020.1'),'020.1')
            request_id = request_action(foreman,'save',None,details)['id']
            self.assertEqual(state(request_id)['stage'],'draft')
            self.assertEqual(state(request_id)['items'][0]['fields']['operation_no'],'025')
            request_action(foreman,'submit',request_id,details)
            self.assertEqual(state(request_id)['stage'],'submitted')
            with self.assertRaises(workflow.WorkflowError) as forbidden:
                request_action(inspector,'accept',request_id,{})
            self.assertEqual(forbidden.exception.status,403)
            request_action(head,'return',request_id,{'review_note':'Уточните реквизиты'})
            self.assertEqual(state(request_id)['review_note'],'Уточните реквизиты')
            request_action(foreman,'submit',request_id,details)
            request_action(head,'accept',request_id,{})
            self.assertEqual(state(request_id)['stage'],'assigning')
            self.assertEqual(state(request_id)['unassigned_count'],2)
            first, second = [position['id'] for position in state(request_id)['items']]
            assigned = dict(assignee=2,due=due,check_quantity=2)
            with self.assertRaises(workflow.WorkflowError) as forbidden:
                action(foreman,'task',None,dict(assigned,item=first))
            self.assertEqual(forbidden.exception.status,403)
            task = action(head,'task',None,dict(assigned,item=first,control_no='090',standard='Подмена'))['id']
            self.assertEqual(state(request_id)['stage'],'in_progress')
            self.assertEqual(state(request_id)['unassigned_count'],1)
            card = dict(date='2026-12-07',checked=2,np=1,description='Шероховатость',
                        measurements=[dict(parameter='Ra',first_value='0,64')])
            with self.assertRaises(workflow.WorkflowError):
                action(inspector,'card',task,dict(card,checked=3))
            for field in ('causes','defects'):
                with self.assertRaises(workflow.WorkflowError):
                    action(inspector,'card',task,{**card,field:'Д1'})
            entry = action(inspector,'card',task,card)['entry']
            self.assertEqual(state(request_id)['stage'],'assigning')
            good = action(head,'task',None,dict(assigned,item=second,control_no='020',standard='Учебный стандарт'))['id']
            self.assertEqual(state(request_id)['unassigned_count'],0)
            action(head,'card',good,{**card,'np':0,'defects':'','description':''})
            with self.assertRaises(workflow.WorkflowError) as outcome:
                action(inspector,'act',good,{})
            self.assertEqual(outcome.exception.status,409)
            self.assertEqual(state(request_id)['stage'],'awaiting_decision')
            engineer = (4,'Инженер','engineer')
            with self.assertRaises(workflow.WorkflowError):
                action(inspector,'act',task,dict(direction='ЗРА'))
            number = action(engineer,'act',task,dict(direction='ЗРА'))['number']
            with server.database() as db:
                db.executemany('INSERT OR REPLACE INTO meta VALUES (?,?)',[
                    ('Код причины НП',json.dumps({'П120':'Ошибка технологии'})),
                    ('Код дефекта НП',json.dumps({'Д1':'Шероховатость'}))])
            with self.assertRaises(workflow.WorkflowError):
                action(head,'approve',task,dict(decision='Допустить'))
            with self.assertRaises(workflow.WorkflowError):
                action(foreman,'route',task,dict(version=0,target='facts'))
            issues = [dict(serial='1',description='Шероховатость',defect='Д1')]
            with self.assertRaises(workflow.WorkflowError):
                action(inspector,'route',task,dict(version=0,target='head',issues=issues))
            action(engineer,'route',task,dict(version=0,target='head',issues=issues))
            action(head,'route',task,dict(version=1,target='facts'))
            with self.assertRaises(workflow.WorkflowError):
                action(head,'route',task,dict(version=0,target='facts'))
            # Simulate an existing pre-v.11 act for the legacy compatibility checks below.
            with server.database() as connection:
                connection.execute('DELETE FROM act_routes WHERE task=?', (task,))
            self.assertEqual(state(request_id)['stage'],'awaiting_decision')
            with self.assertRaises(workflow.WorkflowError) as forbidden:
                action(inspector,'act-submit',task,{})
            self.assertEqual(forbidden.exception.status,403)
            action(head,'act-review',task,{})
            action(head,'act-submit',task,{})
            action(head,'act-submit',task,{})
            self.assertEqual(state(request_id)['stage'],'awaiting_decision')
            action(head,'approve',task,dict(decision='Допустить'))
            self.assertEqual(state(request_id)['stage'],'closed')
            with self.assertRaises(workflow.WorkflowError) as closed:
                action(head,'task',None,dict(assigned,item=first))
            self.assertEqual(closed.exception.status,409)
            with server.database() as connection:
                tasks = {item['id']:item for item in workflow.list_tasks(connection,head)['tasks']}
                item = tasks[task]
                master = workflow.master_workspace(workflow.list_tasks(connection,foreman))
            self.assertEqual((item['fields']['control_no'],item['fields']['standard']), ('015','Учебная КД ДСЕ-1'))
            self.assertEqual((tasks[good]['fields']['control_no'],tasks[good]['fields']['standard']), ('020','Учебный стандарт'))
            self.assertEqual([entry['id'] for entry in master['requests']], [request_id])
            self.assertEqual([result['id'] for result in master['tasks']], [good,task])
            self.assertIsNone(master['tasks'][0]['act'])
            self.assertEqual(master['tasks'][1]['card']['measurements'][0]['first_value'],'0,64')
            self.assertEqual([event['action'] for event in item['act']['history']], [
                'Оформлен акт ОК', workflow.ACT_REVIEWED, workflow.ACT_SUBMITTED, 'Утверждён акт ОК',
            ])
            self.assertEqual((item['request_id'],item['quantity'],item['check_quantity']), (request_id,3,2))
            record = next(row for row in server.load()['records'] if row[0]==entry)
            self.assertEqual(record[45],number)
            self.assertEqual(record[48],'Допустить')
            with server.database() as connection:
                with self.assertRaises(workflow.WorkflowError) as forbidden:
                    workflow.label_tasks(connection,foreman,{'tasks':[task]})
                self.assertEqual(forbidden.exception.status,403)
                with self.assertRaises(workflow.WorkflowError) as forbidden:
                    workflow.label_tasks(connection,inspector,{'tasks':[good]})
                self.assertEqual(forbidden.exception.status,403)
                engineer = (4,'Инженер','engineer')
                labels = workflow.label_tasks(connection,engineer,{'tasks':[task,good,task]})
                self.assertEqual(labels[1]['inspector_id'],head[0])
                pdf = render_labels(labels)
                self.assertTrue(pdf.startswith(b'%PDF-'))
                self.assertEqual(pdf.count(b'/Type /Page\n'),2)
                self.assertEqual(pdf.count(b'/MediaBox [ 0 0 283.4646 198.4252 ]'),2)
                sheets = printable_pages(pdf)['pages']
                self.assertEqual([(sheet['width'],sheet['height']) for sheet in sheets], [(100,70)] * 2)
                self.assertNotEqual(sheets[0]['image'], sheets[1]['image'])
                self.assertIsNone(labels[0]['label_printed_at'])
                self.assertEqual(workflow.mark_labels_printed(connection,engineer,{'tasks':[task,task]}),1)
                self.assertEqual(connection.execute('SELECT printed_by FROM control_label_prints WHERE task=?',(task,)).fetchone(),
                                 (engineer[0],))
            with server.database() as connection:
                printed,unprinted = workflow.label_tasks(connection,head,{'tasks':[task,good]})
                self.assertIsNotNone(printed['label_printed_at'])
                self.assertIsNone(unprinted['label_printed_at'])
            for kind, address, value in [('card','E16','0,64'),('act','G4',number),('act','D89','Допустить')]:
                book = openpyxl.load_workbook(io.BytesIO(workflow.workbook_document(item,kind,{})),read_only=True)
                try:
                    self.assertEqual(book.active[address].value,value)
                finally:
                    book.close()
            for kind, pages, size in [('card',1,landscape(A4)),('act',4,A4)]:
                with self.subTest(pdf=kind):
                    payload = render_pdf(workflow.workbook_document(item,kind,{}))
                    self.assertTrue(payload.startswith(b'%PDF-'))
                    self.assertEqual(payload.count(b'/Type /Page\n'),pages)
                    width, height = (f'{dimension:.4f}'.rstrip('0') for dimension in size)
                    self.assertEqual(payload.count(f'/MediaBox [ 0 0 {width} {height} ]'.encode()),pages)
                    printable = printable_pages(payload)['pages']
                    paper_size = (297,210) if kind == 'card' else (210,297)
                    self.assertEqual([(sheet['width'],sheet['height']) for sheet in printable], [paper_size] * pages)

    def test_repeat_review_inspector_and_instrument(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'repeat.sqlite3'
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                users = {login.removeprefix('review-'):(i,n,r) for login,i,n,r in
                         db.execute('SELECT login,id,name,role FROM employees')}
            server.seed_example_tasks()
            engineer, inspector = users['engineer'], users['inspector-2']
            def route(db):
                return next(t['act']['route'] for t in workflow.list_tasks(db,engineer)['tasks'] if t['id']==11)
            with server.database() as db:
                workflow.mutate(db,users['admin'],'route',11,dict(target='inspection',inspector=inspector[0],
                                due='2026-12-21',version=len(route(db)['events'])),review_session=True)
                tid = route(db)['rechecks'][-1]['task']
                demo = {t['id']:t for t in workflow.list_tasks(db,engineer,review_session=True)['tasks']}
                self.assertEqual(demo[tid]['repeat']['review_issuer'],engineer[1])
                self.assertEqual(demo[11]['act']['route']['rechecks'][-1]['review_issuer'],engineer[1])
                self.assertEqual(demo[tid]['creator_id'],users['admin'][0])
                self.assertNotIn('review_issuer',route(db)['rechecks'][-1])
            def submit(db,tool,review):
                workflow.mutate(db,users['admin'],'card',tid,dict(date='2026-12-20',
                    findings=[dict(tool=tool,fact='0,32',ok=True)]),review_session=review)
            expired = next(x['label'] for x in workflow.INSTRUMENTS.values() if x['due'] and x['due']<'2026-12-20')
            with self.assertRaisesRegex(workflow.WorkflowError,'МК'), server.database() as db:
                submit(db,expired,True)
            with self.assertRaisesRegex(workflow.WorkflowError,'Учебный'), server.database() as db:
                submit(db,workflow.TRAINING_TOOL,False)
            with server.database() as db:
                submit(db,workflow.TRAINING_TOOL,True)
                label, = workflow.label_tasks(db,inspector,dict(tasks=[tid]))
                self.assertEqual(label['inspector'],inspector[1])
                self.assertEqual(label['card']['recorded_by_id'],users['admin'][0])
                self.assertEqual(route(db)['rechecks'][-1]['author'],inspector[1])
                self.assertIn('Повторный контроль завершён',route(db)['notices'][-1])
                self.assertEqual(route(db)['stage'],'review')

    def test_otk_roster_upgrade(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'otk.sqlite3'
            server.initialize()
            expected = json.loads(staff_directory.SEED.read_text(encoding='utf-8'))['otk']
            self.assertEqual(len(expected), 8)
            def roster(db):
                group = next(g for g in staff_directory.catalog(db) if g['key']=='otk')
                return {p['name']:(p['position'],p['department']) for p in group['people']}
            positions = {name:(position,department) for name,position,department in expected}
            with server.database() as db:
                self.assertEqual(roster(db), positions)
                db.execute("DELETE FROM meta WHERE key='staff_otk_12'")
                db.execute("DELETE FROM staff_directory WHERE directory='otk' AND name=?", (expected[1][0],))
                db.execute("UPDATE staff_directory SET position='Старая должность',department='' WHERE directory='otk'")
                staff_directory.save(db,dict(directory='otk',name='Прежний сотрудник'))
                ids = dict(db.execute("SELECT name,id FROM staff_directory WHERE directory='otk'"))
                old = ids.pop('Прежний сотрудник')
                employee = workflow.directory_inspector(db,old)
                other = db.execute("SELECT * FROM staff_directory WHERE directory!='otk' ORDER BY id").fetchall()
            server.initialize()
            with server.database() as db:
                self.assertEqual(roster(db), positions)
                self.assertEqual(db.execute("SELECT * FROM staff_directory WHERE directory NOT IN ('otk','otk_archive') ORDER BY id").fetchall(),other)
                current = dict(db.execute("SELECT name,id FROM staff_directory WHERE directory='otk'"))
                self.assertTrue(ids.items() <= current.items())
                self.assertNotEqual(workflow.directory_inspector(db,current[expected[-1][0]]),employee)
                self.assertEqual(db.execute('SELECT name FROM employees WHERE id=?',(employee,)).fetchone(),('Прежний сотрудник',))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(),[])
                with self.assertRaises(workflow.WorkflowError):
                    workflow.directory_inspector(db,old)
                staff_directory.save(db,dict(directory='otk',name='Новый сотрудник'))
            server.initialize()
            with server.database() as db:
                self.assertIn('Новый сотрудник',roster(db))

    def test_staff_heads(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'roles.sqlite3'
            server.initialize()
            with server.database() as db:
                planner = 'Малкина Оксана Викторовна'
                title = 'Главный специалист УМТСиК'
                lookup = "SELECT position FROM staff_directory WHERE directory='supply' AND name=?"
                self.assertEqual(db.execute(lookup,(planner,)).fetchall(),[(title,)])
                db.execute("DELETE FROM staff_directory WHERE directory='supply' AND name=?",(planner,))
                db.execute("DELETE FROM meta WHERE key IN ('staff_heads_011','staff_master_011','staff_project_012','staff_planner_012')")
                db.execute("DELETE FROM staff_directory WHERE directory='acts' AND name='Опекунов Александр Игоревич'")
                db.execute("DELETE FROM staff_directory WHERE directory='acts' AND name='Щукин Владимир Леонидович'")
                db.execute("UPDATE staff_directory SET position='Мастер участка' WHERE directory='acts' AND name='Соколов Илья Викторович'")
                db.execute("UPDATE staff_directory SET position='Начальник отдела' WHERE directory='otk' AND name='Акулкин Сергей Михайлович'")
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                people = workflow.act_people.directory(db)
                self.assertEqual(db.execute(lookup,(planner,)).fetchall(),[(title,)])
                self.assertEqual(workflow.ROLES['planner'],title)
                self.assertEqual(db.execute("SELECT name,role FROM employees WHERE login='review-planner'").fetchone(),
                                 (planner,'planner'))
                self.assertFalse(any(person['name']==planner for person in people.values()))
                for role,name,position in [('project','Опекунов Александр Игоревич','Менеджер проекта ЗРА'),
                                           ('production','Щукин Владимир Леонидович','Мастер участка'),
                                           ('shop','Соколов Илья Викторович','Начальник цеха'),
                                           ('head','Акулкин Сергей Михайлович','Начальник ОТК')]:
                    person, = [v for v in people.values() if v['name']==name]
                    self.assertEqual(person['roles'],[role])
                    self.assertEqual(person['account'],role)
                    for group in (['acts','otk'] if role=='head' else ['acts']):
                        self.assertEqual(db.execute('SELECT position FROM staff_directory WHERE directory=? AND name=?',
                                                    (group,name)).fetchall(),[(position,)])

    def test_stage_deadlines(self):
        for start,end in [('2026-12-21','2026-12-22'),('2026-12-25','2026-12-28'),
                          ('2026-05-08','2026-05-12'),('2026-12-30','2027-01-11')]:
            self.assertEqual(workflow.next_workday(start),end)
        for stage in workflow.act_route.STAGES:
            route = dict(stage=stage,events=[dict(at='2026-12-24T21:05:00+00:00')])
            workflow.stage_dates(route,'2026-12-01')
            self.assertEqual(route.get('due'),None if stage in ('done','work','measures','await_actions') else '2026-12-28')
        route = dict(stage='issued',events=[])
        workflow.stage_dates(route,'2026-12-21')
        self.assertEqual(route['due'],'2026-12-22')

    def test_act_v11(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'acts.sqlite3'
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                actors = {login.removeprefix('review-'):(i,n,r) for login,i,n,r in
                          db.execute('SELECT login,id,name,role FROM employees')}
            server.seed_example_tasks()

            def get(task, role='head'):
                with server.database() as db:
                    return next(t for t in workflow.list_tasks(db,actors[role])['tasks'] if t['id']==task)

            def step(role, target, **fields):
                with server.database() as db:
                    version = len(get(task)['act']['route']['events'])
                    workflow.mutate(db,actors[role],'route',task,dict(version=version,target=target,**fields))

            self.assertEqual(get(7)['act']['status'],'approved')
            self.assertEqual(get(6)['act']['route']['stage'],'final')
            task = 12
            issued = get(task,'engineer')['act']
            self.assertEqual(issued['route']['stage'],'issued')
            self.assertEqual(issued['route']['events'],[])
            self.assertFalse(issued['measures'])
            with self.assertRaises(workflow.WorkflowError):
                step('tech','head')
            with self.assertRaises(workflow.WorkflowError):
                step('head','facts')
            issue = dict(serial='1',description='Ra 0,64',defect='Д1')
            for invalid in [[],[dict(issue,cause='П120')],[dict(issue,serial='')],[issue,dict(issue,serial='2')],[dict(issue,defect='')],[dict(issue,defect='П120')]]:
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','head',issues=invalid)
            with server.database() as db:
                workflow.mutate(db,actors['engineer'],'draft',task,dict(version=0,issues=[dict(issue,cause='')]))
            self.assertEqual(get(task,'engineer')['act']['route']['draft']['issues'][0]['cause'],'')
            step('engineer','head',issues=[issue,dict(issue,description='Повторное отклонение')])
            submitted = get(task)
            self.assertEqual(submitted['act']['route']['stage'],'head')
            self.assertEqual(submitted['card']['defects'],[])
            self.assertEqual(submitted['card']['causes'],[])
            self.assertNotEqual(submitted['card']['description'],issue['description'])
            with server.database() as db:
                values = json.loads(db.execute('SELECT data FROM records WHERE id=?',(submitted['entry'],)).fetchone()[0])
                self.assertEqual(values[21:23],['',''])
                self.assertEqual(values[32:34],['Д1',''])
            book = openpyxl.load_workbook(io.BytesIO(workflow.workbook_document(submitted,'act',{})))
            self.assertFalse(book.active['B40'].value)
            self.assertEqual(book.active['H40'].value,'Д1')
            book.close()
            task = 13
            analysis = get(task,'engineer')['act']['route']
            self.assertEqual(analysis['stage'],'analysis')
            self.assertEqual([i['serial'] for i in analysis['issues']],['1','1','2'])
            codes = ['П101','П120','П120']
            for invalid in [[],codes[:2],codes+['П101'],['П101','','П120'],['Д1']*3]:
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','work',issue_causes=invalid)
            with self.assertRaises(workflow.WorkflowError):
                step('head','work',issue_causes=codes)
            with server.database() as db:
                workflow.mutate(db,actors['engineer'],'draft',task,dict(version=9,issue_causes=['П101','','']))
            draft = get(task,'engineer')['act']['route']
            self.assertEqual(draft['draft']['issues'][0]['cause'],'П101')
            self.assertFalse(draft['issues'][0]['cause'])
            step('engineer','work',issue_causes=codes)
            result = get(task)
            route = result['act']['route']
            self.assertEqual([i['cause'] for i in route['issues']],codes)
            self.assertFalse(route['events'][0]['issues'][0]['cause'])
            self.assertEqual(route['events'][-1]['issues'],route['issues'])
            with server.database() as db:
                values = json.loads(db.execute('SELECT data FROM records WHERE id=?',(result['entry'],)).fetchone()[0])
                self.assertEqual(values[21:23],['П101','П120'])
                self.assertEqual(values[32:34],['Д1','Д2Л'])
            book = openpyxl.load_workbook(io.BytesIO(workflow.workbook_document(result,'act',{})))
            self.assertEqual(len(book.active['B13'].value.splitlines()),3)
            self.assertEqual(book.active['B40'].value,'П101')
            book.close()
            route['issues'] = [dict(route['issues'][0],description=f'Отклонение {i}') for i in range(75)]
            payload = workflow.workbook_document(result,'act',{})
            book = openpyxl.load_workbook(io.BytesIO(payload))
            annex = book['Несоответствия']
            self.assertIn('Отклонение 74',annex.cell(annex.max_row,1).value)
            self.assertEqual(len(annex._print_area.ranges),3)
            book.close()
            self.assertTrue(render_pdf(payload).startswith(b'%PDF'))
            ready = get(11,'engineer')['act']
            self.assertEqual(ready['route']['stage'],'check')
            self.assertFalse(ready['route'].get('rechecks'))
            self.assertIn('inspection',[o['target'] for o in ready['route']['options']])
            self.assertEqual(len(ready['measures']),2)
            self.assertTrue(all(m['result'] for m in ready['measures']))
            self.assertIn('Сменную режущую пластину',ready['measures'][0]['delay'])
            task = 19
            work = get(task,'production')['act']
            self.assertEqual(len(work['measures']),2)
            transfer = next(o for o in work['route']['options'] if o['target']=='check')
            self.assertEqual(transfer['label'],'Передать на повторное предъявление')
            self.assertEqual(transfer['fields'],[])
            with self.assertRaisesRegex(workflow.WorkflowError,'Сначала завершите') as blocked:
                step('production','check')
            self.assertEqual(blocked.exception.status,409)
            correction,action = work['measures']
            def finish(measure):
                with server.database() as db:
                    workflow.mutate(db,actors['executor'],'measure-result',task,
                                    dict(measure=measure['id'],result='Выполнено',delay='Замена инструмента'))
            finish(correction)
            submitted = get(task,'engineer')['act']['route']
            self.assertEqual(submitted['stage'],'check')
            self.assertIn('inspection',[o['target'] for o in submitted['options']])
            # Existing 0.10 acts can still be at work after the correction was recorded.
            with server.database() as db:
                db.execute("DELETE FROM meta WHERE key='parallel_control_011'")
                route = json.loads(db.execute("SELECT data FROM act_routes WHERE task=?",(task,)).fetchone()[0])
                route['stage'] = 'work'
                route['reworked'] = False
                route['events'].pop()
                db.execute('UPDATE act_routes SET data=? WHERE task=?',(json.dumps(route),task))
            server.initialize()
            server.initialize()
            migrated = get(task,'engineer')['act']['route']
            self.assertEqual(migrated['stage'],'check')
            self.assertEqual(len(migrated['events']),len(submitted['events']))
            for operation in ('measure-result','delegate','material'):
                with self.assertRaises(workflow.WorkflowError) as denied, server.database() as db:
                    workflow.mutate(db,actors['engineer'],operation,task,dict(measure=action['id'],
                        result='Готово',assignee=actors['tech'][0],reason='Замещение',version=len(submitted['events'])))
                self.assertEqual(denied.exception.status,403)
            for invalid in ('','2026-02-30'):
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','inspection',inspector=actors['inspector-2'][0],due=invalid)
            step('engineer','inspection',inspector=actors['inspector-2'][0])
            repeat = get(task)['act']['route']['rechecks'][-1]['task']
            self.assertEqual(get(repeat)['due'],workflow.next_workday(workflow.local_day().isoformat()))
            with server.database() as db:
                workflow.mutate(db,actors['inspector-2'],'card',repeat,
                                dict(date='2027-01-12',findings=[dict(fact='0,32',ok=True)]))
            waiting = get(task,'engineer')['act']['route']
            self.assertEqual(waiting['stage'],'await_actions')
            self.assertEqual(waiting['owner_roles'],['Исполнитель мер'])
            self.assertEqual(waiting['owners'],[actors['executor'][1]])
            self.assertFalse(waiting['options'])
            self.assertNotIn('due',waiting)
            with self.assertRaises(workflow.WorkflowError):
                step('engineer','final')
            with self.assertRaises(workflow.WorkflowError):
                step('head','done')
            finish(action)
            self.assertEqual(get(task)['act']['route']['stage'],'review')
            step('engineer','final')
            step('head','done')
            self.assertEqual(get(task)['act']['status'],'approved')
            task = 14
            with self.assertRaises(workflow.WorkflowError):
                step('engineer','redirect')
            step('engineer','redirect',reason='Уточнить меры')
            self.assertFalse(get(task)['act']['measures'])
            step('engineer','tech',reason='Проверить срок')
            self.assertEqual(get(task)['act']['route']['stage'],'tech')
            task = 10
            with server.database() as db:
                choices = workflow.list_tasks(db,actors['tech'])['executors']
                self.assertEqual({p['department'] for p in choices},{'Отдел технического контроля','ОИиР','КО','Механический цех','ОГТ / ГТРиПП'})
                owners = [actors[k][0] for k in ('executor','tech','design','design-ko','engineer','tech-zra')]
                self.assertEqual({p['id'] for p in choices},set(owners))
                plan = [dict(category=kind,owner=owner,description='Проверить',due='2027-01-15')
                        for kind in ('correction','corrective') for owner in owners]
            for decision in ('','Неверное решение'):
                with self.assertRaisesRegex(workflow.WorkflowError,'Сначала выберите'), server.database() as db:
                    workflow.mutate(db,actors['tech'],'draft',task,dict(version=3,decision=decision,plan=plan))
            with server.database() as db:
                workflow.mutate(db,actors['tech'],'draft',task,dict(version=3,plan=[],note='Черновик'))
            for decision in workflow.DECISIONS:
                with server.database() as db:
                    workflow.mutate(db,actors['tech'],'draft',task,dict(version=3,decision=decision,plan=plan))
            saved = get(task,'tech')['act']['route']['draft']['plan']
            self.assertEqual([m['owner'] for m in saved],owners*2)
            start = get(task,'tech')['act']['route']
            self.assertEqual(start['stage'],'tech')
            self.assertFalse(start['decision'])
            self.assertFalse(start.get('plan'))
            self.assertEqual(set(start['decisions']),{'Брак','Допустить','Доработать'})
            self.assertFalse(get(task,'design')['act']['route']['options'])
            with self.assertRaises(workflow.WorkflowError):
                step('tech','techlead',decision='Решение факультативно')
            def row(kind,description):
                return dict(category=kind,description=description,due='2027-01-15',owner=actors['executor'][0])
            step('tech','techlead',decision='Доработать',plan=[row('correction','Доработать деталь')])
            step('techlead','design',designer=actors['design'][0])
            self.assertEqual(get(task,'design')['act']['route']['plan'][0]['author'],actors['tech'][1])
            step('design','designlead',decision='Доработать',plan=[row('corrective','Уточнить КД')])
            rows = get(task)['act']['route']['plan']
            self.assertEqual([(m['author'],m['description']) for m in rows],
                             [(actors['tech'][1],'Доработать деталь'),(actors['design'][1],'Уточнить КД')])
            task = 6
            step('head','redirect',reason='Уточнить причину')
            step('engineer','design',reason='Дополнить заключение')
            self.assertFalse(get(6,'planner')['act']['route']['options'])
            with server.database() as db:
                workflow.mutate(db,actors['inspector'],'return-to-queue',2,{})
            for task, direction, manager, other in [(4,'ЗРА','project','shop'),(5,'КиГО','shop','project')]:
                rows = [issue,dict(issue,serial='2')] if task==4 else [issue]
                if task == 4:
                    with server.database() as db:
                        workflow.mutate(db,actors['engineer'],'act',task,dict(direction=direction))
                    step('engineer','head',issues=rows)
                with self.assertRaises(workflow.WorkflowError):
                    step('head','correct')
                with server.database() as db:
                    workflow.mutate(db,actors['head'],'draft',task,dict(version=1,note='Проверить'))
                self.assertEqual(get(task)['act']['route']['draft']['note'],'Проверить')
                self.assertNotIn('draft',get(task,'tech')['act']['route'])
                with server.database() as db:
                    workflow.mutate(db,actors['head'],'material',task,dict(version=1,name='акт.txt',content='YWJj'))
                self.assertNotIn('files',get(task,'planner')['act']['route'])
                step('head','correct',reason='Уточнить')
                self.assertNotIn('draft',get(task)['act']['route'])
                self.assertEqual(get(task)['act']['route']['files'][0]['name'],'акт.txt')
                step('engineer','head',correction='Уточнено',issues=rows)
                step('head','facts')
                facts = get(task,'production')['act']['route']
                self.assertEqual(facts['label'],'Описание обстоятельств')
                self.assertEqual(facts['options'][0]['fields'],['facts'])
                with self.assertRaises(workflow.WorkflowError):
                    step('tech','tech',facts='Чужой этап')
                with self.assertRaises(workflow.WorkflowError):
                    step('production','tech',facts=' ')
                tech,other_tech = ('tech-zra','tech') if direction=='ЗРА' else ('tech','tech-zra')
                for invalid in [None,actors['head'][0],actors[other_tech][0],-1]:
                    with self.assertRaises(workflow.WorkflowError):
                        step('production','tech',facts='Обработка',technologist=invalid)
                selected = actors[tech][0]
                with server.database() as db:
                    workflow.mutate(db,actors['production'],'draft',task,dict(
                        version=len(facts['events']),facts='Обработка',technologist=selected))
                self.assertEqual(get(task,'production')['act']['route']['draft']['technologist'],selected)
                step('production','tech',facts='Обработка',technologist=selected)
                assigned = get(task,other_tech)['act']['route']
                self.assertEqual(assigned['owners'],[actors[tech][1]])
                self.assertEqual(assigned['events'][-1]['technologist']['id'],selected)
                self.assertFalse(assigned['options'])
                with self.assertRaises(workflow.WorkflowError):
                    step(other_tech,'techlead',decision='Брак')
                decision = dict(decision='Доработать')
                route = get(task,tech)['act']['route']
                self.assertEqual(route['label'],'Определение мер')
                self.assertEqual(route['options'][0]['fields'],['decision'])
                plan = [dict(category='correction',description='Замена',due='2020-01-01',owner=actors['executor'][0])]
                step(tech,'techlead',plan=plan,**decision)
                self.assertFalse(get(task)['act']['measures'])
                lead,other_lead = ('techlead-zra','techlead') if direction=='ЗРА' else ('techlead','techlead-zra')
                expected = 'Буфетов Дмитрий Леонидович' if direction=='ЗРА' else 'Кучинский Игорь Александрович'
                self.assertEqual(route['supervisor']['name'],expected)
                self.assertEqual(get(task,lead)['act']['route']['owners'],[expected])
                self.assertFalse(get(task,other_lead)['act']['route']['options'])
                with self.assertRaises(workflow.WorkflowError):
                    step(other_lead,'design')
                designer,other_designer = ('design-ko','design') if task==4 else ('design','design-ko')
                step(lead,'design',designer=actors[designer][0])
                route = get(task,designer)['act']['route']
                self.assertEqual(route['designer']['department'],'КО' if task==4 else 'ОИиР')
                self.assertFalse(get(task,other_designer)['act']['route']['options'])
                self.assertEqual(route['supervisor']['name'],'Гончаров Александр Александрович')
                self.assertEqual(route['label'],'Определение мер')
                self.assertEqual(route['plan'][0]['description'],'Замена')
                step(designer,'designlead',**decision)
                self.assertEqual(get(task,'designlead')['act']['route']['owners'],['Гончаров Александр Александрович'])
                step('designlead','estimate')
                labels = {o['target']:o['label'] for o in get(task,manager)['act']['route']['options']}
                self.assertEqual(labels['deputy'],'Подтвердить возможность доработки' if direction=='КиГО' else 'Доработка целесообразна')
                self.assertEqual(labels['designlead'],'Доработка невозможна' if direction=='КиГО' else 'Доработка нецелесообразна')
                estimates = [dict(issue=i,measure=0,term=f'2027-01-1{i}',cost=str(123+i),resources='Станок') for i in range(len(rows))]
                estimate = dict(estimates=estimates,deputy=actors['deputy'][0])
                with self.assertRaises(workflow.WorkflowError):
                    step(manager,'deputy',estimates=estimates)
                with self.assertRaises(workflow.WorkflowError):
                    step(manager,'deputy',estimates=estimates,deputy=actors[tech][0])
                for invalid in [estimates[:-1],estimates+[estimates[0]],[dict(estimates[0],term='')]+estimates[1:]]:
                    with self.assertRaises(workflow.WorkflowError):
                        step(manager,'deputy',estimates=invalid,deputy=actors['deputy'][0])
                with self.assertRaises(workflow.WorkflowError):
                    step(other,'deputy',**estimate)
                step(manager,'deputy',**estimate)
                assigned = get(task,'deputy')['act']['route']
                actions = {o['target']:o['label'] for o in assigned['options']}
                self.assertEqual(actions['analysis'],'Согласовать меры')
                self.assertEqual(actions['estimate'],'Вернуть на пересмотр')
                if direction=='КиГО':
                    step('deputy','estimate',reason='Уточните срок')
                    self.assertEqual(get(task,manager)['act']['route']['stage'],'estimate')
                    step(manager,'deputy',**estimate)
                self.assertEqual(assigned['owners'],['Кузнецов Сергей Юрьевич'])
                self.assertEqual([x['term'] for x in assigned['events'][-1]['estimates']],[x['term'] for x in estimates])
                step('deputy','analysis')
                self.assertFalse(get(task)['act']['measures'])
                step('engineer','work',issue_causes=['П120']*len(rows))
                m = get(task)['act']['measures'][0]
                self.assertEqual(m['category'],'correction')
                with self.assertRaises(workflow.WorkflowError), server.database() as db:
                    workflow.mutate(db,actors['executor'],'measure-result',task,dict(measure=m['id'],result='Готово'))
                with server.database() as db:
                    workflow.mutate(db,actors['executor'],'measure-result',task,
                                    dict(measure=m['id'],result='Готово',delay='Ожидание инструмента'))
                self.assertEqual(get(task)['act']['route']['stage'],'check')
                assignment = dict(inspector=actors['inspector'][0],due='2027-01-15')
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','review',check='В допуске')
                with self.assertRaises(workflow.WorkflowError):
                    step('head','inspection',**assignment)
                step('engineer','inspection',**assignment)
                tid = get(task)['act']['route']['rechecks'][-1]['task']
                self.assertEqual(get(tid)['repeat']['parent'],task)
                self.assertEqual(get(task)['act']['route']['owner_roles'],['Контролёр ОТК'])
                self.assertEqual(get(tid)['due'],assignment['due'])
                self.assertEqual(get(task)['act']['route']['due'],get(tid)['due'])
                self.assertEqual(get(tid)['check_quantity'],len(rows))
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','inspection',**assignment)
                with self.assertRaises(workflow.WorkflowError):
                    step('engineer','final')
                def send_card(role,results):
                    with server.database() as db:
                        workflow.mutate(db,actors[role],'card',tid,dict(date='2027-01-12',findings=results))
                passed = dict(fact='0,32',ok=True)
                failed = dict(fact='0,64',ok=False)
                with self.assertRaises(workflow.WorkflowError):
                    send_card('engineer',[passed]*len(rows))
                with self.assertRaises(workflow.WorkflowError):
                    send_card('inspector',[])
                if task==4:
                    send_card('inspector',[passed,failed])
                    failed_id = tid
                    self.assertIsNone(get(task)['label_replaced_by'])
                    self.assertIsNone(get(failed_id)['label_replaced_by'])
                    with server.database() as db:
                        workflow.mark_labels_printed(db,actors['engineer'],dict(tasks=[failed_id]))
                    self.assertEqual(get(task)['act']['route']['stage'],'tech')
                    self.assertEqual(get(tid)['card']['np'],1)
                    with self.assertRaises(workflow.WorkflowError), server.database() as db:
                        workflow.mutate(db,actors['engineer'],'act',tid,{})
                    step(tech,'techlead',plan=plan,**decision)
                    step(lead,'design',designer=actors[designer][0])
                    step(designer,'designlead',**decision)
                    step('designlead','estimate')
                    step(manager,'deputy',estimates=estimates[:1],deputy=actors['deputy'][0])
                    step('deputy','analysis')
                    step('engineer','work',issue_causes=['П120']*len(rows))
                    m2 = get(task)['act']['measures'][-1]
                    with server.database() as db:
                        workflow.mutate(db,actors['executor'],'measure-result',task,
                                        dict(measure=m2['id'],result='Исправлено',delay='Ожидание'))
                    self.assertEqual(get(task)['act']['route']['stage'],'check')
                    with server.database() as db:
                        directory_id = db.execute("SELECT id FROM staff_directory WHERE directory='otk' AND name=?",
                                                  (actors['inspector'][1],)).fetchone()[0]
                        draft = dict(directory_assignee=directory_id,due=assignment['due'])
                        workflow.mutate(db,actors['engineer'],'draft',task,
                                        dict(version=len(get(task)['act']['route']['events']),**draft))
                    self.assertEqual(get(task,'engineer')['act']['route']['draft']['directory_assignee'],directory_id)
                    self.assertEqual(get(task,'engineer')['act']['route']['draft']['due'],draft['due'])
                    step('engineer','inspection',**draft)
                    self.assertEqual(get(task)['act']['route']['rechecks'][-1]['assignee'],actors['inspector'][1])
                    tid = get(task)['act']['route']['rechecks'][-1]['task']
                    self.assertEqual(get(tid)['check_quantity'],1)
                    self.assertEqual(get(tid)['repeat']['issues'][0]['serial'],'2')
                self.assertIsNone(get(task)['label_replaced_by'])
                send_card('inspector',[passed])
                self.assertEqual(get(task)['label_replaced_by'],tid)
                self.assertIsNone(get(tid)['label_replaced_by'])
                self.assertIsNone(get(10)['label_replaced_by'])
                if task==4:
                    self.assertEqual(get(failed_id)['label_replaced_by'],tid)
                    self.assertTrue(get(failed_id)['label_printed_at'])
                    self.assertEqual(get(failed_id)['card']['np'],1)
                    with self.assertRaises(workflow.WorkflowError) as stale, server.database() as db:
                        workflow.mark_labels_printed(db,actors['engineer'],dict(tasks=[tid,failed_id]))
                    self.assertEqual(stale.exception.status,409)
                    self.assertIsNone(get(tid)['label_printed_at'])
                with server.database() as db:
                    with self.assertRaisesRegex(workflow.WorkflowError,'перенесён в историю'):
                        workflow.label_tasks(db,actors['engineer'],dict(tasks=[task]))
                    self.assertEqual(workflow.label_tasks(db,actors['engineer'],dict(tasks=[tid]))[0]['id'],tid)
                with self.assertRaises(workflow.WorkflowError):
                    send_card('inspector',[passed])
                self.assertEqual(get(task)['act']['route']['stage'],'review')
                step('engineer','final')
                step('head','done')
                result = get(task)
                self.assertEqual(result['act']['status'],'approved')
                self.assertIn('Соответствует',result['act']['recheck'])
                self.assertTrue(result['act']['route']['notices'])
                payload = workflow.workbook_document(result,'act',{})
                book = openpyxl.load_workbook(io.BytesIO(payload))
                self.assertIn('ОК-КРК-',book.active['F93'].value)
                self.assertTrue(any('Обработка' in str(book.active[f'B{i}'].value) for i in range(118,126)))
                book.close()
                with server.database() as db:
                    row = db.execute('SELECT data FROM records WHERE id=?',(result['entry'],)).fetchone()
                    self.assertEqual(json.loads(row[0])[47], 'Доработать')

    def test_personal_approval(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'personal.sqlite3'
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                for login,role in [('alternate','techlead'),('second','tech'),('otherdesign','designlead')]:
                    workflow.create_user(db,login,login,role,'Test-only-password')
                users = {login.removeprefix('review-'):(i,n,r) for login,i,n,r in
                         db.execute('SELECT login,id,name,role FROM employees')}
            server.seed_example_tasks()

            def change(key, **updates):
                i,_,role = users[key]
                with server.database() as db:
                    server.act_people.save(db,dict(rows=[dict(id=i,roles=[role],**updates)]),workflow.WorkflowError)

            def route(key):
                with server.database() as db:
                    return next(t['act']['route'] for t in workflow.list_tasks(db,users[key])['tasks'] if t['id']==10)

            def send(key,target,**values):
                with server.database() as db:
                    workflow.mutate(db,users[key],'route',10,dict(version=len(route(key)['events']),target=target,**values))

            with self.assertRaises(workflow.WorkflowError):
                change('tech',manager=users['techlead-zra'][0])
            change('tech',manager=None)
            with self.assertRaises(workflow.WorkflowError):
                send('tech','techlead',decision='Брак')
            change('tech',manager=users['techlead'][0])
            send('tech','techlead',decision='Брак')
            self.assertFalse(route('alternate')['options'])
            today = workflow.local_day().isoformat()
            alternate = users['alternate'][0]
            change('techlead',substitute=alternate,replaceFrom=today,replaceTo=today)
            self.assertTrue(route('alternate')['supervisor']['substituting'])
            with self.assertRaises(workflow.WorkflowError):
                send('techlead','tech',reason='Вернуть')
            send('alternate','tech',reason='Уточнить')
            self.assertFalse(route('second')['options'])
            self.assertTrue(route('tech')['options'])
            change('techlead',substitute=alternate,replaceFrom='2000-01-01',replaceTo='2000-01-02')
            self.assertFalse(route('tech')['supervisor']['substituting'])
            change('tech',manager=alternate)
            send('tech','techlead',decision='Брак')
            self.assertFalse(route('techlead')['options'])
            send('alternate','design',designer=users['design'][0])
            send('design','designlead',decision='Брак')
            self.assertFalse(route('otherdesign')['options'])
            send('designlead','design',reason='Исправить')
            self.assertEqual(route('design')['owners'],[users['design'][1]])

    def test_act_roles_and_delegation(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'roles.sqlite3'
            server.initialize()
            with server.database() as db:
                server.create_review_users(db,'Test-only-password')
                actors = {login.removeprefix('review-'):(i,n,r) for login,i,n,r in
                          db.execute('SELECT login,id,name,role FROM employees')}
            server.seed_example_tasks()
            tech, executor = actors['tech'],actors['executor']
            def assign(person, roles):
                with server.database() as db:
                    server.act_people.save(db,dict(rows=[dict(id=person,roles=roles)]),workflow.WorkflowError)
            def action(actor,operation,task,**fields):
                with server.database() as db:
                    workflow.mutate(db,actor,operation,task,fields)
            with server.database() as db:
                staff = next(p for i,p in server.act_people.directory(db).items() if i<0)
                measure = db.execute('SELECT id FROM control_measures WHERE task=19').fetchone()[0]
            assign(staff['id'],['production','executor'])
            with server.database() as db:
                workflow.create_user(db,'linked',staff['name'],'production','Test-only-password')
                linked = next(p for p in server.act_people.directory(db).values() if p['name']==staff['name'])
                self.assertGreater(linked['id'],0)
                self.assertEqual(set(linked['roles']),{'production','executor'})
            with self.assertRaises(workflow.WorkflowError):
                assign(tech[0],['admin'])
            assign(tech[0],['tech','head','executor'])
            with server.database() as db:
                task = next(t for t in workflow.list_tasks(db,tech)['tasks'] if t['id']==5)
                self.assertTrue(task['act']['route']['options'])
            assign(tech[0],['tech','executor'])
            with self.assertRaises(workflow.WorkflowError) as denied:
                action(tech,'route',5,version=1,target='facts')
            self.assertEqual(denied.exception.status,403)
            action(executor,'delegate',19,measure=measure,assignee=tech[0],reason='Замещение')
            with self.assertRaises(workflow.WorkflowError):
                assign(tech[0],['tech'])
            with self.assertRaises(workflow.WorkflowError):
                action(executor,'measure-result',19,measure=measure,result='Готово',delay='Простой')
            with server.database() as db:
                workflow.mutate(db,actors['admin'],'measure-result',19,
                                dict(measure=measure,result='Готово',delay='Простой',executor_name='Другой'),
                                review_session=True)
            with server.database() as db:
                act = next(t['act'] for t in workflow.list_tasks(db,actors['admin'])['tasks'] if t['id']==19)
                done = next(m for m in act['measures'] if m['id']==measure)
                self.assertEqual((done['executor_id'],done['executor_name']),tech[:2])
                self.assertEqual((done['recorded_by_id'],done['completed_by']),actors['admin'][:2])
                self.assertEqual(done['delay'],'Простой')
                other = next(m for m in act['measures'] if m['id']!=measure)
                workflow.mutate(db,actors['admin'],'measure-result',19,
                                dict(measure=other['id'],result='Готово',delay='Простой',review_session=True))
            with server.database() as db:
                act = next(t['act'] for t in workflow.list_tasks(db,actors['admin'])['tasks'] if t['id']==19)
                self.assertNotIn('executor_name',next(m for m in act['measures'] if m['id']==other['id']))
            assign(tech[0],['tech'])
            with self.assertRaises(workflow.WorkflowError):
                action(tech,'delegate',19,measure=measure,assignee=executor[0],reason='Поздно')

    def test_review_with_older_installation(self):
        import manage
        with tempfile.TemporaryDirectory() as temp:
            tool = Maintenance(Path(temp))
            sha = 'a' * 40
            old = tool.snapshot_path(sha) / 'scripts' / 'manage.py'
            old.parent.mkdir(parents=True)
            old.write_text('raise AssertionError("old review menu")')
            write_json(tool.active, {'sha':sha})
            with patch.object(sys, 'argv', ['manage.py','review','--home',temp]), \
                    patch.object(Maintenance,'review') as review, patch.object(manage,'run') as delegate:
                manage.main()
                review.assert_called_once_with()
                delegate.assert_not_called()

    def test_review_branch(self):
        with tempfile.TemporaryDirectory() as temp:
            tool = Maintenance(Path(temp))
            tool.state.mkdir()
            tool.git('init', '--bare', '--quiet')
            tree = tool.git('write-tree')
            def commit(label, second, parent=None):
                env = dict(os.environ, GIT_AUTHOR_NAME='Test', GIT_AUTHOR_EMAIL='test@example.org',
                           GIT_COMMITTER_NAME='Test', GIT_COMMITTER_EMAIL='test@example.org',
                           GIT_COMMITTER_DATE=f'2026-01-01T00:00:0{second}Z')
                args = ['-p', parent] if parent else []
                sha = tool.git('commit-tree', tree, '-m', label, *args, env=env)
                tool.git('update-ref', 'refs/remotes/otk2026/'+label, sha)
                return sha
            base = commit('base',0)
            main = commit('main',1,base)
            commit('codex/stale',5,base)
            commit('other',6,main)
            with patch.object(tool,'sync',return_value=main), patch('builtins.input',side_effect=AssertionError):
                tool.review()
                self.assertFalse(tool.checked.exists())
                commit('codex/older',2,main)
                latest = commit('codex/latest',3,main)
                with patch.object(tool,'snapshot',side_effect=StopIteration) as snapshot:
                    with self.assertRaises(StopIteration):
                        tool.review()
                    snapshot.assert_called_once_with(latest)

    def test_fork_preview(self):
        import manage
        with tempfile.TemporaryDirectory() as temp:
            tool = Maintenance(Path(temp))
            tool.state.mkdir()
            with patch.object(tool, 'git', return_value='a'*40) as git:
                tool.sync(preview=True)
                self.assertIn('https://github.com/otk2026/ok-tmc-journal.git',git.call_args_list[-2].args)
                self.assertEqual(git.call_args.args[-1],'refs/remotes/otk2026/main')
                tool.sync()
                self.assertIn('https://github.com/Sergey-Shark/ok-tmc-journal.git',git.call_args_list[-2].args)
                self.assertEqual(git.call_args.args[-1],'refs/remotes/origin/main')
            write_json(tool.active, {'sha':'b'*40})
            write_json(tool.home/'version.json',{'version':'1.4.0','notes':'Тест'})
            source=tool.state/'review-demo-saved'/'journal.sqlite3'
            source.parent.mkdir()
            with sqlite3.connect(source) as db:
                db.execute('CREATE TABLE tasks(name TEXT)')
                db.execute("INSERT INTO tasks VALUES ('Проверка')")
            db.close()
            before=source.read_bytes()
            def check(folder, exe, path, **kwargs):
                self.assertNotEqual(path,source)
                self.assertEqual(manage.read_json(path.parent/'review-window.json')['login'],'review-admin')
                with sqlite3.connect(path) as db:
                    self.assertEqual(db.execute('SELECT name FROM tasks').fetchone()[0],'Проверка')
                    db.execute('DELETE FROM tasks')
                db.close()
            with patch.object(tool,'sync',return_value='a'*40) as sync, \
                    patch.object(tool,'git',return_value='c'*40+' refs/remotes/otk2026/codex/test Test'), \
                    patch.object(tool,'snapshot',return_value=tool.home), patch.object(tool,'python'), \
                    patch.object(tool,'start_window',side_effect=check) as window:
                tool.review()
                sync.assert_called_once_with(preview=True)
                self.assertFalse(window.call_args.args[2].exists())
            self.assertEqual(source.read_bytes(),before)
            self.assertEqual(tool.installed_program()[1],'b'*40)
            self.assertFalse(tool.checked.exists())

    def test_review_window(self):
        import desktop
        import subprocess
        from http.cookiejar import CookieJar
        from urllib.error import HTTPError
        from urllib.request import build_opener, HTTPCookieProcessor
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'.updates'/'review-test'/'journal.sqlite3'
            path.parent.mkdir(parents=True)
            revision = '0123456789ab'
            env = dict(os.environ,JOURNAL_DB=str(path),JOURNAL_REVIEW=revision)
            def prepare():
                subprocess.run([sys.executable,str(server.ROOT/'server.py'),'--review-accounts'],
                               env=env,check=True,capture_output=True)
            with patch.object(server,'DB',path), patch.object(desktop,'DB',path):
                prepare()
                self.assertEqual(desktop.window_handler()[0],server.Handler)
                with patch.dict(os.environ,JOURNAL_REVIEW=revision):
                    handler,link = desktop.window_handler()
                    self.assertIsNot(handler,server.Handler)
                    self.assertIs(desktop.window_handler()[0],server.Handler)
                with ThreadingHTTPServer(('127.0.0.1',0),handler) as http:
                    origin = f'http://127.0.0.1:{http.server_port}'
                    thread = threading.Thread(target=http.serve_forever,daemon=True)
                    thread.start()
                    try:
                        browser = build_opener(HTTPCookieProcessor(CookieJar()))
                        def data():
                            with browser.open(origin+'/api/data') as response:
                                return json.load(response)
                        with self.assertRaises(HTTPError) as error:
                            data()
                        self.assertEqual(error.exception.code,401)
                        with browser.open(origin+link) as page:
                            self.assertEqual(page.url,origin+'/')
                        self.assertEqual(data()['user']['role'],'admin')
                        self.assertFalse(data()['persistent_demo'])
                        roster = next(group['people'] for group in data()['staff_directory'] if group['key']=='otk')
                        choices = data()['review_users']
                        self.assertEqual(len(roster),8)
                        self.assertFalse(any('Волков Павел Олегович' in item['label'] for item in choices))
                        for person in roster:
                            label = person['name']+' · '+person['position']
                            account, = [item['id'] for item in choices if item['label']==label]
                            with browser.open(Request(origin+'/api/review-user/'+str(account),data=b'{}',
                                                      headers={'Origin':origin})) as response:
                                self.assertEqual(response.status,200)
                            self.assertEqual(data()['user']['name'],person['name'])
                        with self.assertRaises(HTTPError):
                            browser.open(Request(origin+'/api/demo-reset',data=b'',
                                         headers={'Origin':origin,'X-Reset-Demo':'confirm'}))
                        with self.assertRaises(HTTPError):
                            urlopen(origin+link)
                        with server.database() as db:
                            ids = dict(db.execute('SELECT role,id FROM employees'))
                        for role in ('planner','inspector','engineer','admin'):
                            req = Request(origin+'/api/review-user/'+str(ids[role]),data=b'{}',headers={'Origin':origin})
                            with self.assertRaises(HTTPError):
                                urlopen(req)
                            with browser.open(req) as response:
                                self.assertEqual(response.status,200)
                            self.assertEqual(data()['user']['role'],role)
                    finally:
                        http.shutdown()
                        thread.join()
                # A copy with existing accounts receives its own temporary administrator.
                prepare()
                with patch.dict(os.environ,JOURNAL_REVIEW=revision):
                    handler,_ = desktop.window_handler()
                    self.assertNotEqual(handler.current,ids['admin'])
                with server.database() as db:
                    self.assertEqual(workflow.employee(db,handler.current)[2],'admin')

    def test_demo_resume_and_reset(self):
        import desktop
        from http.cookiejar import CookieJar
        from urllib.error import HTTPError
        from urllib.request import build_opener, HTTPCookieProcessor
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'.updates'/'review-demo-saved'/'journal.sqlite3'
            revision = '0123456789ab'
            def launch():
                write_json(path.with_name('review-window.json'),
                           dict(revision=revision, login='review-admin', db=str(path.resolve())))
                return desktop.window_handler()

            with patch.object(server,'DB',path), patch.object(desktop,'DB',path), patch.dict(
                    os.environ,JOURNAL_REVIEW=revision,JOURNAL_DEMO='1'):
                server.initialize()
                write_json(path.with_name('demo.json'),dict(source=revision))
                with server.database() as db:
                    server.create_review_users(db,'Test-only-password')
                    engineer = db.execute("SELECT id FROM employees WHERE role='engineer'").fetchone()[0]
                    workflow.create_user(db,'review-legacy','Волков Павел Олегович','engineer','Test-only-password')
                fresh = path.with_name('clean.sqlite3')
                from manage import copy_database
                copy_database(path, fresh)
                with server.database() as db:
                    db.execute("INSERT INTO meta VALUES ('progress','true')")
                for visit in range(2):
                    handler,link = launch()
                    with ThreadingHTTPServer(('127.0.0.1',0),handler) as http:
                        origin = f'http://127.0.0.1:{http.server_port}'
                        threading.Thread(target=http.serve_forever,daemon=True).start()
                        browser = build_opener(HTTPCookieProcessor(CookieJar()))
                        def post(action,headers=None):
                            with browser.open(Request(origin+'/api/'+action,data=b'',
                                    headers={'Origin':origin,**(headers or {})})) as response:
                                self.assertEqual(response.status,200)
                        try:
                            with browser.open(origin+link):
                                pass
                            if visit==0:
                                post('review-user/'+str(engineer))
                                post('demo-route',{'X-Demo-User':str(engineer),'X-Demo-Route':'#desk/rework'})
                                continue
                            self.assertEqual(handler.current,engineer)
                            with browser.open(origin+'/api/data') as response:
                                payload = json.load(response)
                                self.assertTrue(payload['persistent_demo'])
                                labels = [item['label'] for item in payload['review_users']]
                                self.assertFalse(any('Волков Павел Олегович' in label for label in labels))
                                self.assertEqual(labels.count('Дымин Максим Сергеевич · Заместитель начальника ОТК'),1)
                            with self.assertRaises(HTTPError):
                                post('demo-reset')
                            with server.database() as db:
                                self.assertEqual(dict(db.execute("SELECT * FROM demo_state"))['demo_route'],'#desk/rework')
                                self.assertTrue(db.execute("SELECT 1 FROM meta WHERE key='progress'").fetchone())
                            def rebuild(args,**kw):
                                copy_database(fresh,Path(kw['env']['JOURNAL_DB']))
                            with patch.object(desktop.subprocess,'run',side_effect=rebuild):
                                post('demo-reset',{'X-Reset-Demo':'confirm'})
                            with server.database() as db:
                                self.assertFalse(db.execute("SELECT 1 FROM meta WHERE key='progress'").fetchone())
                                self.assertEqual(workflow.employee(db,handler.current)[2],'admin')
                                self.assertFalse(db.execute('SELECT 1 FROM demo_state').fetchone())
                        finally:
                            http.shutdown()

    def test_examples_use_same_program_as_regular_launch(self):
        for installed in (True, False):
            with self.subTest(installed=installed), tempfile.TemporaryDirectory() as temp:
                # Windows TEMP can use an 8.3 alias while the launcher uses the resolved path.
                home = Path(temp).resolve()
                maintenance = Maintenance(home)
                maintenance.db = home / 'production.sqlite3'
                maintenance.db.write_bytes(b'working journal')
                sha = 'a' * 40 if installed else 'b' * 40
                folder = maintenance.snapshot_path(sha) if installed else home
                folder.mkdir(parents=True, exist_ok=True)
                write_json(folder / 'version.json', {'version': '1.0.0', 'notes': 'Test'})
                if installed:
                    write_json(maintenance.active, {'sha': sha, 'version': '1.0.0'})
                maintenance.repo.mkdir(parents=True, exist_ok=True)
                (maintenance.repo / 'HEAD').touch()
                executable = Path(sys.executable)

                def seed(folder, executable, path, sha, examples):
                    self.assertTrue(examples)
                    path.write_bytes(b'initial')

                with (patch.object(maintenance, 'python', return_value=executable),
                      patch.object(maintenance, 'sync', return_value='b' * 40) as sync,
                      patch.object(maintenance, 'prepare_review', side_effect=seed) as prepare,
                      patch.object(maintenance, 'start_window') as start):
                    maintenance.launch()
                    maintenance.demo()
                    saved = start.call_args.args[2]
                    saved.write_bytes(b'progress')
                    maintenance.demo()
                    self.assertEqual(saved.read_bytes(), b'progress')
                    maintenance.db, real = saved, maintenance.db
                    with self.assertRaises(RuntimeError):
                        maintenance.demo()
                    maintenance.db = real
                regular, demo, resumed = start.call_args_list
                self.assertEqual(demo, resumed)
                self.assertEqual(regular.args, (folder, executable, maintenance.db))
                self.assertEqual(demo.args[:2], regular.args[:2])
                demo_db = demo.args[2]
                self.assertNotEqual(demo_db, maintenance.db)
                self.assertEqual(demo_db.parent.name, 'review-demo-saved')
                self.assertEqual(maintenance.db.read_bytes(), b'working journal')
                self.assertEqual(demo.kwargs, {'review': sha[:12], 'demo': True})
                prepare.assert_called_once()
                self.assertEqual(sync.call_count, int(not installed))


if __name__ == '__main__':
    os.environ.pop('JOURNAL_REVIEW', None)
    unittest.main()
