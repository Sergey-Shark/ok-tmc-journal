"""Name directories copied from the incoming-control reference database."""
import json
import sqlite3
from pathlib import Path

from workflow import ROLES, WorkflowError


DIRECTORIES = {
    'otk': 'Сотрудники ОТК',
    'lab': 'Сотрудники ИЛ',
    'metrology': 'Сотрудники МК',
    'supply': 'Сотрудники снабжения',
    'acts': 'Участники актов',
    'parameters': 'Участники назначения параметров',
}
SEED = Path(__file__).with_name('staff_directory_seed.json')


def update_otk(connection):
    if connection.execute("SELECT 1 FROM meta WHERE key='staff_otk_12'").fetchone():
        return
    roster = json.loads(SEED.read_text(encoding='utf-8'))['otk']
    if not roster:
        raise ValueError('Пустой список сотрудников ОТК')
    # Keep directory IDs for old tasks, including employees no longer in the roster.
    keys = [name.casefold() for name, _, _ in roster]
    placeholders = ','.join('?' for _ in keys)
    connection.execute(f"""
        UPDATE staff_directory SET directory='otk_archive'
        WHERE directory='otk' AND name_key NOT IN ({placeholders})
    """, keys)
    connection.executemany("""
        INSERT INTO staff_directory(directory,name,name_key,position,department)
        VALUES ('otk',?,?,?,?)
        ON CONFLICT(directory,name_key) DO UPDATE SET
            name=excluded.name, position=excluded.position, department=excluded.department
    """, [(name,name.casefold(),position,department) for name,position,department in roster])
    connection.executemany("""
        UPDATE staff_directory SET position=?, department=?
        WHERE directory IN ('acts','parameters') AND name_key=?
          AND (department IN ('ОТК','Отдел технического контроля')
               OR (department='' AND position LIKE '%ОТК'))
    """, [(position,department,name.casefold()) for name,position,department in roster])
    connection.execute("INSERT INTO meta VALUES ('staff_otk_12','true')")


def initialize(connection):
    connection.execute('''
        CREATE TABLE IF NOT EXISTS staff_directory (
            id INTEGER PRIMARY KEY, directory TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
            position TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '', UNIQUE(directory,name_key)
        )
    ''')
    connection.execute('BEGIN IMMEDIATE')
    if connection.execute("SELECT 1 FROM meta WHERE key='vk_staff_directory_seeded'").fetchone():
        if not connection.execute("SELECT 1 FROM meta WHERE key='staff_heads_011'").fetchone():
            connection.executemany("""
                UPDATE staff_directory SET position=?
                WHERE directory=? AND name_key=? AND position=?
            """, [('Начальник цеха','acts','Соколов Илья Викторович'.casefold(),'Мастер участка'),
                  ('Начальник ОТК','otk','Акулкин Сергей Михайлович'.casefold(),'Начальник отдела')])
            connection.execute("INSERT INTO meta VALUES ('staff_heads_011','true')")
        if not connection.execute("SELECT 1 FROM meta WHERE key='staff_master_011'").fetchone():
            name = 'Щукин Владимир Леонидович'
            connection.execute("""
                INSERT OR IGNORE INTO staff_directory(directory,name,name_key,position)
                VALUES ('acts',?,?,'Мастер участка')
            """, (name,name.casefold()))
            connection.execute("INSERT INTO meta VALUES ('staff_master_011','true')")
        if not connection.execute("SELECT 1 FROM meta WHERE key='staff_project_012'").fetchone():
            name = 'Опекунов Александр Игоревич'
            connection.execute('''
                INSERT INTO staff_directory(directory,name,name_key,position,department)
                VALUES ('acts',?,?,'Менеджер проекта ЗРА','ЗРА')
                ON CONFLICT(directory,name_key) DO UPDATE SET position=excluded.position
            ''', (name,name.casefold()))
            connection.execute("INSERT INTO meta VALUES ('staff_project_012','true')")
        if not connection.execute("SELECT 1 FROM meta WHERE key='staff_planner_012'").fetchone():
            name = 'Малкина Оксана Викторовна'
            connection.execute('''
                INSERT INTO staff_directory(directory,name,name_key,position,department)
                VALUES ('supply',?,?,?,'УМТСиК')
                ON CONFLICT(directory,name_key) DO UPDATE SET position=excluded.position
            ''', (name,name.casefold(),ROLES['planner']))
            connection.execute("INSERT INTO meta VALUES ('staff_planner_012','true')")
        update_otk(connection)
        return
    source = json.loads(SEED.read_text(encoding='utf-8'))
    connection.executemany('''
        INSERT OR IGNORE INTO staff_directory(directory,name,name_key,position,department) VALUES (?,?,?,?,?)
    ''', [(directory,name,name.casefold(),position,department) for directory in DIRECTORIES
           for name,position,department in source[directory]])
    connection.execute("INSERT INTO meta VALUES ('vk_staff_directory_seeded','true'),('staff_heads_011','true'),('staff_master_011','true'),('staff_project_012','true'),('staff_planner_012','true'),('staff_otk_12','true')")


def catalog(connection):
    groups = {key: {'key':key,'label':label,'people':[]} for key,label in DIRECTORIES.items()}
    accounts = {}
    account_people = []
    for name,role in connection.execute("SELECT name,role FROM employees WHERE secret<>'' ORDER BY name,id"):
        role_label = ROLES[role]
        accounts.setdefault(' '.join(name.split()).casefold(), set()).add(role_label)
        account_people.append(dict(name=name,position='',department='',roles=[role_label]))
    for id_,group,name,key,position,department in connection.execute('''
        SELECT id,directory,name,name_key,position,department FROM staff_directory WHERE directory!='otk_archive' ORDER BY name,id
    '''):
        groups[group]['people'].append(dict(id=id_,name=name,position=position,department=department,
                                             roles=sorted(accounts.get(key, ()))))
    if account_people:
        groups['accounts'] = dict(key='accounts',label='Сотрудники ОК',people=account_people)
    return list(groups.values())


def save(connection, payload):
    directory = payload.get('directory')
    if directory not in DIRECTORIES:
        raise WorkflowError('Выберите справочник ФИО')
    id_ = payload.get('id')
    if id_ is not None and (type(id_) is not int or id_ < 1):
        raise WorkflowError('Некорректный номер записи справочника')
    name = ' '.join(payload.get('name', '').split())
    position = payload.get('position', '').strip()
    department = payload.get('department', '').strip()
    if not name or len(name)>160 or len(position)>300 or len(department)>300:
        raise WorkflowError('Укажите ФИО и проверьте длину полей')
    try:
        if id_ is None:
            connection.execute('''
                INSERT INTO staff_directory(directory,name,name_key,position,department) VALUES (?,?,?,?,?)
            ''', (directory,name,name.casefold(),position,department))
        else:
            changed = connection.execute('''
                UPDATE staff_directory SET name=?,name_key=?,position=?,department=? WHERE directory=? AND id=?
            ''', (name,name.casefold(),position,department,directory,id_)).rowcount
            if not changed:
                raise WorkflowError('Запись справочника не найдена',404)
            connection.execute('''
                UPDATE employees SET name=? WHERE secret='' AND id=(
                    SELECT employee_id FROM directory_task_assignees WHERE directory_id=?)
            ''', (name,id_))
    except sqlite3.IntegrityError as error:
        raise WorkflowError('Это ФИО уже есть в выбранном справочнике',409) from error
    return name
