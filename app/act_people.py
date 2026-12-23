"""Role assignments restricted to nonconformity acts."""
from datetime import date
import json
import re

SCHEMA = """
CREATE TABLE IF NOT EXISTS act_people(
 person INTEGER PRIMARY KEY, profile TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_measure_info(
 measure INTEGER PRIMARY KEY REFERENCES control_measures(id) ON DELETE CASCADE,
 info TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS act_measure_files(
 file INTEGER PRIMARY KEY REFERENCES act_materials(id) ON DELETE CASCADE,
 measure INTEGER NOT NULL REFERENCES control_measures(id) ON DELETE CASCADE);
"""
HELP = {
    'head':'Согласует и утверждает акт ОК', 'engineer':'Оформляет акт, выбирает коды причин и дефектов, проверяет доработку',
    'inspector':'Фиксирует результаты контроля и описание несоответствия в карте', 'production':'Описывает обстоятельства, выбирает технолога и выполняет доработку',
    'tech':'Определяет технологические меры', 'techlead':'Согласует решения технологов своего направления',
    'design':'Проверяет причины и дополняет меры', 'designlead':'Согласует решение конструктора',
    'project':'ЗРА · оценивает стоимость и срок', 'shop':'КиГО · оценивает срок и ресурсы',
    'deputy':'Согласует решение от производства', 'executor':'Выполняет персональные поручения',
}
# Suggestions for reference entries, never automatic grants to accounts.
SUGGEST = {'Начальник цеха':['shop'], 'Начальник ОТК':['head'], 'Ведущий инженер ОТК':['engineer'],
           'Контролёр ОТК':['inspector'], 'Контролер качества продукции и технологического процесса':['inspector'],
           'Зам. начальника управления по производству (АУП МПГ)':['deputy'],
           'Главный конструктор':['designlead'], 'Инженер-конструктор':['design','executor'], 'Мастер участка':['production','executor'],
           'Менеджер проекта ЗРА':['project'], 'Специалист ОМТО':['executor']}


def directory(db):
    profiles = {i:json.loads(raw) for i,raw in db.execute('SELECT person,profile FROM act_people')}
    staff = {k:(i,n,p,d) for i,k,n,p,d in db.execute(
        "SELECT id,name_key,name,position,department FROM staff_directory WHERE directory='acts'")}
    result = {}
    seen = set()
    for i,name,role in db.execute("SELECT id,name,role FROM employees WHERE secret<>'' ORDER BY name,id"):
        key = ' '.join(name.split()).casefold()
        if role == 'planner':
            continue
        seen.add(key)
        _,_,position,dept = staff.get(key,(0,name,'',''))
        result[i] = dict(id=i,name=name,account=role,position=position,department=dept,email='',
                         roles=[role] if role in HELP else [])
        result[i].update(profiles.get(i,{}))
    for key,(i,name,position,dept) in staff.items():
        if key not in seen:
            result[-i] = dict(id=-i,name=name,account='',position=position,department=dept,email='',
                              roles=SUGGEST.get(position,[]))
            if profiles.get(-i,{}).get('staff_name') == name:
                result[-i].update(profiles[-i])
    return dict(sorted(result.items(),key=lambda item:item[1]["name"].casefold()))


def save(db, data, error):
    people = directory(db)
    if not isinstance(data,dict) or not isinstance(data.get('rows'),list):
        raise error('Проверьте данные справочника')
    for row in data['rows']:
        if not isinstance(row,dict) or type(row.get('id')) != int or row['id'] not in people:
            raise error('Состав сотрудников изменился. Обновите справочник.',409)
        roles = row.get('roles')
        if not isinstance(roles,list) or any(not isinstance(r,str) or r not in HELP for r in roles):
            raise error('Неизвестная роль участника')
        profile = dict(roles=sorted(set(roles)))
        for key in ('position','department','email'):
            val = row.get(key,people[row['id']].get(key,''))
            if not isinstance(val,str) or len(val)>300:
                raise error('Проверьте должность, подразделение и почту')
            profile[key] = val.strip()
        if profile['email'] and not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',profile['email']):
            raise error('Проверьте электронную почту')
        person = people[row['id']]
        if 'executor' in person['roles'] and 'executor' not in roles and db.execute(
                'SELECT 1 FROM control_measures WHERE assignee=? AND completed IS NULL LIMIT 1',(row['id'],)).fetchone():
            raise error('Сначала передайте незавершённые меры сотрудника '+person['name'],409)
        direction = row.get('techDirection',person.get('techDirection',''))
        if direction not in ('','ЗРА','КиГО'):
            raise error('Проверьте направление технолога')
        profile['techDirection'] = direction
        for key in ('manager','substitute'):
            value = row.get(key,person.get(key))
            if value is not None:
                if type(value)!=int or value<=0 or value not in people or value==row['id']:
                    raise error('Выберите другого сотрудника с учётной записью для '+person['name'])
                profile[key] = value
        if 'substitute' in profile and not set(roles).intersection(('techlead','designlead')):
            raise error('Замещение доступно для руководителей технологов и конструкторов')
        if 'substitute' in profile:
            try:
                for key in ('replaceFrom','replaceTo'):
                    profile[key] = date.fromisoformat(row.get(key,person.get(key))).isoformat()
            except (TypeError,ValueError):
                raise error('Укажите обе даты замещения для '+person['name'])
            if profile['replaceFrom']>profile['replaceTo']:
                raise error('Дата окончания замещения раньше начала')
        if row['id']<0:
            profile['staff_name'] = person['name']
        db.execute('INSERT OR REPLACE INTO act_people VALUES (?,?)',(row['id'],json.dumps(profile,ensure_ascii=False)))

    # Validate the resulting directory, including roles changed in the same request.
    people = directory(db)
    for person in people.values():
        seen = set()
        current = person
        while current.get('manager'):
            if current['id'] in seen:
                raise error('Циклическое подчинение у сотрудника '+person['name'])
            seen.add(current['id'])
            current = people[current['manager']]
        for field in ('manager','substitute'):
            if not person.get(field):
                continue
            target = people[person[field]]
            required = {role+'lead' for role in ('tech','design') if role in person['roles']} if field=='manager' else (
                set(person['roles']) & {'techlead','designlead'})
            if not required.issubset(target['roles']):
                raise error('У сотрудника '+target['name']+' нет роли для согласования решений '+person['name'])
            if required and target.get('techDirection') and target['techDirection']!=person.get('techDirection'):
                raise error('Проверьте направления сотрудников '+person['name']+' и '+target['name'])


def assigned(people, user):
    return set(people.get(user[0],{}).get('roles', []))


def executor(people, owner, error):
    if type(owner)!=int or owner<=0 or 'executor' not in people.get(owner,{}).get('roles',[]):
        raise error('Выберите сотрудника с учётной записью и ролью «Исполнитель мер»')
    return people[owner]['name']


def link_profile(db, employee, name):
    # Only an explicitly saved profile for one unambiguous account can be linked.
    key = ' '.join(name.split()).casefold()
    matches = [(i,json.loads(raw)) for i,raw in db.execute('SELECT person,profile FROM act_people WHERE person<0')
               if json.loads(raw).get('staff_name','').casefold()==key]
    if len(matches)!=1:
        return
    person, profile = matches[0]
    if not db.execute("SELECT 1 FROM staff_directory WHERE directory='acts' AND id=? AND name_key=?",
                      (-person,key)).fetchone():
        return
    if sum(' '.join(n.split()).casefold()==key for n, in db.execute("SELECT name FROM employees WHERE secret<>''"))==1:
        db.execute('UPDATE act_people SET person=? WHERE person=?',(employee,person))


def specialist(people, person_id, direction, role, error):
    person = people.get(person_id) if type(person_id) is int and person_id>0 else None
    if not person or role not in person['roles'] or (role!='deputy' and person.get('techDirection') not in (None,'',direction)):
        if role=='deputy':
            raise error('Выберите согласующего из справочника «ЗНУ»')
        title = 'технолога' if role=='tech' else 'конструктора'
        raise error('Выберите '+title+' из справочника участников актов для направления '+direction)
    return dict(id=person_id,name=person['name'],department=person['department'])


def supervisor(people, employee, role, direction, today):
    person = people.get(employee, {})
    manager = people.get(person.get('manager'))
    def eligible(p):
        return (p and p['id']!=employee and role+'lead' in p['roles']
                and p.get('techDirection') in (None,'',direction))
    if not eligible(manager):
        return None
    acting = manager
    if manager.get('substitute') and manager['replaceFrom']<=today<=manager['replaceTo']:
        acting = people.get(manager['substitute'])
        if not eligible(acting):
            return None
    return dict(id=acting['id'],name=acting['name'],manager=manager['name'],substituting=acting!=manager)
