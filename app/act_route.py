"""Approval of operational nonconformities, СПЗРА v.11."""
from datetime import date, datetime, timezone
import re

import act_people

ROLES = {
    'production': 'Мастер участка / начальник смены / руководитель ИЛ',
    'tech': 'ОГТ / ГТРиПП', 'techlead': 'Главный технолог',
    'design': 'Конструктор', 'designlead': 'Главный конструктор',
    'project': 'Менеджер проекта ЗРА', 'shop': 'Начальник цеха / заместитель КиГО',
    'deputy': 'Зам. начальника управления по производству',
}
OTK = ('engineer', 'head')
RECIPIENTS = ('Акимов Михаил Борисович', 'Цветков Алексей Александрович',
              'Опекунов Александр Игоревич', 'Голощапова Татьяна Александровна')
GROUPS = ['Согласование ОТК', 'Определение мер', 'Согласование решения',
          'Доработка и контроль', 'Утверждение ОТК', 'Утверждён']
# Stage name, acting roles, position in the compact path.
STAGES = {
    'issued': ('Оформление акта', ('engineer',), 0),
    'correct': ('Корректировка акта в ОТК', ('engineer',), 0),
    'head': ('Согласование акта в ОТК', ('head',), 0),
    'facts': ('Описание обстоятельств', ('production',), 1),
    'tech': ('Определение мер', ('tech',), 1),
    'techlead': ('Согласование технологических мер', ('techlead',), 1),
    'design': ('Определение мер', ('design',), 1),
    'designlead': ('Согласование конструкторского решения', ('designlead',), 1),
    'estimate': ('Оценка доработки', (), 2),
    'agree': ('Согласование без доработки', (), 2),
    'deputy': ('Согласование мер по производству', ('deputy',), 2),
    'work': ('Выполнение доработки', ('production',), 3),
    'check': ('Проверка мер и назначение контроля', ('engineer',), 3),
    'inspection': ('Повторный контроль', (), 3),
    'await_actions': ('Контроль пройден · ожидается выполнение корректирующих действий', (), 3),
    'review': ('Анализ результатов доработки', OTK, 3),
    'tech_again': ('Решение ОГТ по доработке', ('tech',), 3),
    'lead_again': ('Согласование технологии доработки', ('techlead',), 3),
    'design_again': ('Решение ОИиР / КО по доработке', ('design',), 3),
    'analysis': ('Анализ принятых решений', ('engineer',), 2),
    'measures': ('Выполнение мер', ('engineer',), 3),
    'redirect': ('Направление на устранение замечаний', OTK, 4),
    'final': ('Утверждение акта в ОТК', ('head',), 4),
    'done': ('Утверждён', (), 5),
}
FIELDS = {
    'note': 'Комментарий', 'reason': 'Замечания и требуемые исправления',
    'facts': 'Обстоятельства выполненных работ', 'cause': 'Коренная причина',
    'actions': 'Корректирующие мероприятия', 'decision': 'Решение',
    'cost': 'Стоимость доработки, руб.', 'resources': 'Оценка обеспеченности ресурсами',
    'term': 'Срок доработки', 'work': 'Выполненная доработка',
    'check': 'Результат повторного контроля', 'opinion': 'Заключение',
    'correction': 'Исправления по замечаниям',
}


def new(direction, error):
    if direction not in ('ЗРА', 'КиГО'):
        raise error('Укажите направление ЗРА или КиГО')
    return dict(direction=direction, stage='issued', events=[], decision='', reworked=False)


def actions(route):
    stage = route['stage']
    # Targets are selected server-side, including both branches after design approval.
    branch = 'estimate' if route['decision'] == 'Доработать' else 'agree'
    estimate = 'cost' if route['direction'] == 'ЗРА' else 'resources'
    options = []

    def add(target, label, fields='', back=False):
        options.append(dict(target=target, label=label, fields=fields.split(), back=back))

    def reject(target, label='Вернуть с замечаниями'):
        add(target, label, 'reason', True)

    if stage == 'issued':
        add('head', 'Отправить на согласование в ОТК')
    elif stage == 'head':
        add('facts', 'Согласовать акт')
        reject('correct')
    elif stage == 'correct':
        add('head', 'Повторно направить в ОТК', 'correction')
    elif stage == 'facts':
        add('tech', 'Передать технологу', 'facts')
    elif stage in ('tech', 'design'):
        add(stage+'lead', 'Передать меры на согласование', 'decision')
        if stage == 'design':
            reject('tech', 'Уточнить решение ОГТ')
        reject('correct', 'Вернуть в ОТК')
    elif stage == 'techlead':
        add('design', 'Согласовать и передать конструктору')
        reject('tech')
    elif stage == 'designlead':
        add(branch, 'Передать на оценку доработки' if branch == 'estimate' else 'Согласовать без доработки')
        if route['events'][-1]['stage'] == 'design_again':
            reject('design_again')
        else:
            reject('design')
    elif stage == 'estimate':
        shop = route['direction']=='КиГО'
        confirm = 'Подтвердить возможность доработки' if shop else 'Доработка целесообразна'
        add('deputy', confirm, '' if route.get('issues') and route.get('plan') else estimate+' term')
        reject('designlead', 'Доработка невозможна' if shop else 'Доработка нецелесообразна')
    elif stage == 'agree':
        add('deputy', 'Согласовать без доработки')
        reject('designlead')
    elif stage == 'deputy':
        add('analysis', 'Согласовать меры')
        reject(branch, 'Вернуть на пересмотр')
        reject('designlead', 'Вернуть главному конструктору')
        reject('techlead', 'Вернуть главному технологу')
        reject('correct', 'Вернуть в ОТК')
    elif stage == 'work':
        add('check', 'Передать на повторное предъявление')
    elif stage == 'check':
        add('inspection', 'Сформировать задание на повторный контроль')
    elif stage == 'review' and route.get('rechecks'):
        add('final', 'Направить начальнику ОТК на утверждение')
    elif stage == 'review':
        add('final', 'Повторное согласование не требуется', 'opinion')
        add('tech_again', 'На повторное согласование', 'opinion')
    elif stage == 'tech_again':
        add('lead_again', 'Передать заключение', 'opinion')
        reject('work', 'Повторить доработку')
    elif stage == 'lead_again':
        add('design_again', 'Согласовать доработку')
        reject('tech_again')
    elif stage == 'design_again':
        add('designlead', 'Принять решение по доработке', 'decision opinion')
        reject('tech_again', 'Уточнить заключение ОГТ')
    elif stage == 'analysis':
        if route.get('issues'):
            if branch == 'estimate' or route.get('plan'):
                add('work' if branch == 'estimate' else 'measures', 'Подтвердить → Выполнение мер')
            else:
                add('final', 'Подтвердить → На утверждение')
        reject('redirect', 'Вернуть на уточнение')
    elif stage == 'measures':
        add('final', 'Передать на утверждение')
    elif stage == 'final':
        add('done', 'Утвердить акт')
        reject('redirect')
    elif stage == 'redirect':
        for target in ('correct', 'facts', 'tech', 'design', branch):
            title = STAGES[target][0]
            if target in ('tech','design'):
                title += ' · '+('технолог' if target=='tech' else 'конструктор')
            reject(target, title)
        if route['reworked'] and all(i.get('cause') for i in route.get('issues',[])):
            reject('work', 'Повторить доработку')
    return options


def view(route, user, roles, decisions, grants, people, today):
    stage = route['stage']
    label, owners, index = STAGES[stage]
    if stage=='review' and route.get('rechecks'):
        owners = ('engineer',)
    if stage in ('estimate', 'agree'):
        owners = ('project',) if route['direction'] == 'ЗРА' else ('shop',)
    owner_roles = [roles[r] for r in owners]
    if stage=='inspection':
        owner_roles = [roles['inspector']]
    elif stage=='await_actions':
        owner_roles = [roles['executor']]
    owner_names = [roles[r] for r in owners]
    allowed = bool(grants.intersection(owners))
    if stage=='deputy' and route.get('deputy'):
        owner_names = [route['deputy']['name']]
        allowed = allowed and route['deputy']['id']==user[0]
    if stage=='inspection':
        owner_names = [route['rechecks'][-1]['assignee']]
    supervisor = None
    for role,field,steps,approvals in [
            ('tech','technologist',('tech','tech_again'),('techlead','lead_again')),
            ('design','designer',('design','design_again'),('designlead',))]:
        if stage not in steps+approvals:
            continue
        employee = route.get(field,{}).get('id')
        if employee:
            owner_names = [route[field]['name']]
            allowed = allowed and user[0]==employee
        elif stage in steps and allowed:
            employee = user[0]
        supervisor = act_people.supervisor(people,employee,role,route['direction'],today)
        if stage in approvals:
            owner_names = [supervisor['name']] if supervisor else ['Руководитель не назначен']
            allowed = bool(supervisor and supervisor['id']==user[0])
        break
    allowed = allowed or user[2]=='admin'
    notices = []
    for event in route['events']:
        if event['stage'] == 'head' and not event['back'] and user[1] in RECIPIENTS:
            notices.append('Оформлен Акт о несоответствии.')
        if ('decision' in event['values'] or (event['stage'] == 'tech_again' and not event['back'])) and grants.intersection((*OTK,'inspector')):
            notices.append('По Акту о несоответствии принято решение.')
        if event['stage']=='inspection' and user[2]=='engineer':
            notices.append('Повторный контроль завершён. '+event['action']+' · '+event['values'].get('check',''))
    options = actions(route) if allowed else []
    if route['decision'] and stage not in ('done','correct','head','facts','tech','inspection','check','review','await_actions') and (grants.intersection(OTK) or user[2]=='admin'):
        options.append(dict(target='amend', label='Изменить решение ОТК',
                            fields=['decision', 'correction'], back=True))
    # Display current stage names in older acts without rewriting stored events.
    events = [dict(e, title=STAGES[e['stage']][0]) if e['stage'] in
              ('techlead', 'designlead', 'deputy', 'inspection', 'review', 'lead_again') else e
              for e in route['events']]
    return dict(route, events=events, label=label, index=index, groups=GROUPS, owners=owner_names, owner_roles=owner_roles,
                supervisor=supervisor,
                fields=FIELDS, decisions=decisions, options=options, notices=notices)


def advance(route, user, roles, decisions, data, error, grants, people, today):
    state = view(route, user, roles, decisions, grants, people, today)
    if data.get('version') != len(route['events']):
        raise error('Этап уже изменился. Обновите карточку акта.', 409)
    option = next((o for o in state['options'] if o['target'] == data.get('target')), None)
    if not option:
        raise error('Действие недоступно на этом этапе', 403)
    stage = route['stage']
    specialist_step = stage in ('tech','tech_again','design','design_again')
    if specialist_step and not option['back'] and not state['supervisor']:
        raise error('Не назначен руководитель или недоступен заместитель. Проверьте справочник «Участники актов и роли».')
    values = {}
    for key in option['fields'] + ['note']:
        val = data.get(key, '')
        if not isinstance(val, str) or len(val) > 3000 or (key != 'note' and not val.strip()):
            raise error('Проверьте поле «'+FIELDS[key]+'»')
        if val.strip():
            values[key] = val.strip()
    if 'term' in values:
        try:
            date.fromisoformat(values['term'])
        except ValueError:
            raise error('Укажите дату доработки')
    if 'cost' in values and not re.fullmatch(r'[0-9]+([.,][0-9]{1,2})?', values['cost']):
        raise error('Укажите стоимость в рублях')
    if 'decision' in values:
        if values['decision'] not in decisions:
            raise error('Выберите решение по акту')
        route['decision'] = values['decision']
    route['events'].append(dict(stage=route['stage'], title=state['label'], action=option['label'],
                                actor=user[1], role=roles[user[2]], at=datetime.now(timezone.utc).isoformat(),
                                values=values, back=option['back']))
    if state['supervisor']:
        route['events'][-1]['supervisor'] = state['supervisor']
    if specialist_step and not option['back']:
        field = 'technologist' if stage.startswith('tech') else 'designer'
        route.setdefault(field,dict(id=user[0],name=user[1]))
    if route['stage'] == 'work':
        route['reworked'] = True
    # A revision is a new signed entry and must pass approval again.
    if option['target'] == 'amend':
        route['stage'] = 'techlead' if route['stage'] in ('techlead','design') else 'designlead'
    else:
        route['stage'] = option['target']
    return route['events'][-1]
