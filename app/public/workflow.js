'use strict';

const taskFields = {
  product:'Наименование ТМЦ', drawing:'Наименование по КД', designation:'Обозначение ТМЦ', mtp:'№ МТП',
  operation:'Производственная операция', operation_no:'№ производственной операции', control_no:'№ контрольной операции',
  area:'Участок', lot:'Производственная партия', serial:'№ изделия / серия', melt:'№ плавки / партии', material:'Материал',
  kis:'Код КИС', purpose:'Назначение', project:'Проект применения', direction:'Направление производства',
  standard:'НД на контроль', supplier:'Поставщик', instructions:'Что проверить'
};
const measurementFields = [
  ['operation_no','№ операции'],['parameter','Параметр'],['tool','Инструмент'],['first','Первая деталь'],
  ['first_value','Первое значение'],['middle','Промежуточная деталь'],['middle_value','Промежуточное значение'],
  ['last','Последняя деталь'],['last_value','Последнее значение'],['np_parts','№ негодных деталей'],
  ['np_decisions','Заключение по негодным деталям'],['note','Примечание']
];
let controlData = {tasks:[],requests:[],employees:[],user:null};
let controlView = 'all';
let controlId = null;
let deskFilter = 'all';
let controlRefreshedAt = null;

async function sessionLogin() {
  const panel = $('#main');
  panel.innerHTML = '<section class="card chart-card login-card"><h1>Вход в реестр качества продукции</h1>' +
    '<form id="login-form"><label>Логин<input name="login" required autocomplete="username"></label>' +
    '<label>Пароль<input name="password" required type="password" autocomplete="current-password"></label>' +
    '<p class="form-error" role="alert"></p><button class="button primary">Войти</button></form></section>';
  const form = $('#login-form');
  form.onsubmit = async event=>{
    event.preventDefault();
    const submit = form.querySelector('button');
    submit.disabled = true;
    try {
      await postJSON('login',Object.fromEntries(new FormData(form)));
      await refresh();
    } catch (issue) { form.querySelector('.form-error').textContent=issue.message; }
    finally { submit.disabled=false; }
  };
}

async function refreshControl() {
  if (!data.shared) return;
  controlData = await (await request('workflow')).json();
  controlRefreshedAt = new Date();
}

function controlButton(action,label,id='',primary=false) {
  return '<button class="button ' + (primary?'primary':'secondary') + '" data-control="' + action + '" data-id="' +
    escape(id) + '">' + label + '</button>';
}

function canAct(...roles) {
  return canControl() || roles.some(role=>controlData.grants?.includes(role));
}

function canControl(...roles) {
  return controlData.user && (controlData.user.role==='admin' || roles.includes(controlData.user.role));
}

function controlStatus(task) {
  if (!task.card) return task.started_at ? 'В работе' : 'Задание выдано';
  if (!task.card.np) return 'Контроль завершён';
  if (task.repeat) return 'Повторный контроль · '+task.repeat.number;
  if (!task.act) return 'Требуется акт ОК';
  return task.act.status==='approved' ? 'Акт утверждён' : 'Акт в работе';
}

const queueTypes = {
  inspect: ['Карта контроля','Оформить карту','scan','lilac'],
  act: ['Акт ОК','Оформить акт','journal','lilac'],
  measure: ['Корректирующая мера','Внести результат','check','mint'],
  route: ['Согласование акта','Открыть акт','check','lilac'],
  approve: ['Утверждение акта','Открыть акт','check','mint'],
  issued: ['Выданное задание','Открыть задание','box','muted']
};
const deadlineTypes = {
  late:['Просрочено','red'],
  today:['На сегодня','amber'],
  later:['Срок не наступил','mint'],
  undated:['Без срока','muted']
};

function queueDeadline(due,today=controlData.today) {
  if (!due) return 'undated';
  if (due<today) return 'late';
  return due===today ? 'today' : 'later';
}

const specialistRoles=['tech','techlead','design','designlead'];

function techAssignment(route) {
  const last=route.events.at(-1);
  const lead=['techlead','designlead','lead_again'].includes(route.stage);
  const returned=lead ? route.stage==='lead_again' || Boolean(route.rechecks?.length) ||
    route.events.some(e=>e.stage===route.stage) : route.stage==='design'?Boolean(route.rechecks?.length):route.stage==='tech' && last?.stage==='inspection' && last.back;
  const label=lead ? (returned?'↻ Повторное согласование мер':'Согласование мер') :
    (returned?'↻ Повторное определение мер':route.label);
  const received=route.received || '';
  const elapsed=received?Math.max(0,(Date.parse(controlData.today)-Date.parse(received))/86400000):0;
  return {returned,received,elapsed,label,lead};
}

function employeeQueue() {
  const {user,tasks} = controlData;
  if (!user) return [];
  const isLead = ['head','admin'].includes(user.role);
  const items = [];
  for (const task of tasks) {
    const own = task.assignee===user.id;
    if (!task.card && own) items.push({task,kind:'inspect',due:task.due});
    if (!task.card && !own && task.creator_id===user.id) items.push({task,kind:'issued',due:task.due});
    if (task.card?.np && !task.repeat && !task.act && canAct('engineer')) {
      items.push({task,kind:'act',due:''});
    }
    if (task.act?.status!=='open') continue;
    for (const measure of task.act.measures) {
      if (measure.owner===user.id && !measure.completed) items.push({task,kind:'measure',due:measure.due,measure});
    }
    if (task.act.route?.options.some(o=>o.target!=='amend')) {
      const tech=specialistRoles.includes(user.role)?techAssignment(task.act.route):null;
      items.push({task,kind:'route',due:task.act.route.due || '',tech});
    }
    if (!task.act.route && isLead && task.act.measures.every(measure=>measure.completed)) items.push({task,kind:'approve',due:''});
  }
  return items.sort((a,b)=>(a.due || '9999').localeCompare(b.due || '9999') ||
    Number(!!b.tech?.returned)-Number(!!a.tech?.returned) || b.task.id-a.task.id);
}

function queueLink({task,kind,measure}) {
  if (kind==='route' || (kind==='measure' && task.act.route)) return '#controlActs/'+task.id;
  const target = kind==='inspect' ? '/card' : kind==='measure' ? '/measure/'+measure.id :
    ['act','approve'].includes(kind) ? '/act' : '';
  return '#workflow/'+task.id+target;
}

function queueAction(item,classes,content) {
  const {task,kind,measure}=item;
  if (kind==='measure' && task.act.route && measure.owner===controlData.user.id && !measure.completed) {
    return '<button type="button" class="'+classes+'" data-control="measure-result" data-id="'+
      task.id+'-'+measure.id+'">'+content+'</button>';
  }
  return '<a class="'+classes+'" href="'+queueLink(item)+'">'+content+'</a>';
}

function employeeQueueTable(items, department = false) {
  if (!items.length) return empty('В этой очереди пока нет поручений');
  const headers = department ? ['ТМЦ и поручение','Срок','Действие'] :
    ['Поручение','ТМЦ и операция','Документ','Срок','Отметка','Действие'];
  return reportTable(headers,items.map(item=>{
    const {task,kind,due,measure} = item;
    const [defaultLabel,action,glyph,tone] = queueTypes[kind];
    const label=item.tech?.label || defaultLabel;
    const received=item.tech?.received?'<small class="queue-detail">Поступил '+day(item.tech.received)+' · Дней в работе: '+item.tech.elapsed+'</small>':'';
    const [deadline,color] = deadlineTypes[queueDeadline(due)];
    const details = [task.fields.mtp && 'МТП '+task.fields.mtp,task.fields.operation].filter(Boolean).join(' · ');
    if (department) {
      const owner = measure?.name || (kind==='inspect' ? task.assignee_name : '');
      const reference = task.act?.number || 'Задание № '+task.id;
      const inspectOnly = kind==='inspect' && task.assignee!==controlData.user.id && !canControl();
      return [
        '<span class="queue-product">'+escape(task.fields.product)+'</span>' +
          '<small class="queue-detail">'+escape([reference,label,owner].filter(Boolean).join(' · '))+'</small>',
        due ? '<span class="queue-deadline '+color+'">'+day(due)+'</span>' : '—',
        inspectOnly ? '<a class="text-button" href="#workflow/'+task.id+'">Открыть задание</a>' :
          queueAction(item,'text-button',action)
      ];
    }
    return [
      '<span class="queue-kind ' + (item.tech?.returned?'tech-return':tone) + '">' + (item.tech?.returned?'':icon(glyph)) + escape(label) + '</span>'+received,
      '<span class="queue-product">' + escape(task.fields.product) + '</span>' +
        (measure ? '<small class="queue-detail" title="' + escape(measure.description) + '">' + escape(measure.description) + '</small>'
          : details ? '<small class="queue-detail">' + escape(details) + '</small>' : ''),
      kind==='measure' && task.act.route ?
        '<a class="queue-reference text-button" href="'+queueLink(item)+'">'+escape(task.act.number)+'</a>' :
        '<span class="queue-reference">' + escape(task.act ? task.act.number : 'Задание № '+task.id) + '</span>',
      '<span class="queue-date">' + day(due) + '</span>',
      '<span class="queue-deadline ' + color + '">' + deadline + '</span>',
      queueAction(item,'text-button queue-go',action+' '+icon('arrow'))
    ];
  }));
}

function departmentDeskActive() {
  return canControl('head') && !['#desk/employee','#desk/controllers'].includes(location.hash);
}

function deskHeader(department) {
  const {user,today} = controlData;
  const initials = user.name.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase();
  const tabs = canControl('head') ? '<nav class="desk-tabs" aria-label="Рабочие столы">' +
    [['department',escape(user.position || 'Начальник ОТК')],['controllers','Контролёры и ярлыки'],['employee','Сотрудник']].map(([key,label])=>{
      const active = department ? key==='department' : location.hash==='#desk/'+key;
      return '<a class="button '+(active?'primary':'secondary')+'" href="#desk/'+key+'"'+
        (active?' aria-current="page"':'')+'>'+label+'</a>';
    }).join('') + '</nav>' : '';
  const period = department ? '<label class="desk-period">Период показателей<select id="department-period">' +
    Object.entries(departmentPeriods).map(([key,label])=>'<option value="'+key+'"'+
      (departmentPeriod===key?' selected':'')+'>'+label+'</option>').join('')+'</select></label>' : '';
  const updated = department && controlRefreshedAt ? '<small class="headdesk-updated">Обновлено в '+
    new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'}).format(controlRefreshedAt)+
    ' МСК</small>' : '';
  return '<div class="desk-identity"><span class="desk-avatar" aria-hidden="true">' + escape(initials) +
    '</span><div><strong>' + escape(user.name) + '</strong><p>' + escape(isShopMaster() ? 'Мастер участка' : user.position || user.role_label) + ' · ' + day(today) +
    '</p></div><div class="actions">' + tabs + period + updated + '<button type="button" class="button secondary" data-work-refresh>Обновить</button>' +
    '<a class="button secondary" href="#requests">Заявки на контроль</a>'+
    '<a class="button secondary" href="#workflow">' + icon('journal') + 'Задания ОТК</a></div></div>';
}

function deskKpis(tiles) {
  return '<div class="queue-kpis">' + tiles.map(([key,label,value,glyph,color,note])=>{
    const start = key ? '<button class="queue-kpi ' + color + '" type="button" data-desk-filter="' + key +
      '" aria-pressed="' + (deskFilter===key) + '">' : '<div class="queue-kpi ' + color + '">';
    return start + '<span class="queue-kpi-icon">' + icon(glyph) + '</span><span class="queue-kpi-label">' +
      label + '</span><strong>' + value + '</strong>' + (note ? '<small>' + note + '</small>' : '') + (key?'</button>':'</div>');
  }).join('') + '</div>';
}

function deskPriority(item) {
  if (!item) return reportCard('Следующее задание','',empty('Активных поручений пока нет'));
  const {task,kind,measure,due} = item;
  const [defaultLabel,action] = queueTypes[kind];
  const label=item.tech?.label || defaultLabel;
  const [deadline,color] = deadlineTypes[queueDeadline(due)];
  const fields = task.fields;
  const facts = [item.tech?['Акт',task.act.number]:['Задание','№ '+task.id],['Операция',fields.operation],['Участок',fields.area],
    ['В партии',fmt(task.quantity)+' шт.'],['Срок',due && day(due)]];
  if (item.tech?.received) facts.push(['Поступил',day(item.tech.received)],['Дней в работе',String(item.tech.elapsed)]);
  const instructions = item.tech?.returned && item.tech.lead?'Проверьте решение, мероприятия и сроки перед согласованием.':
    item.tech?.returned && task.act.route.stage==='design'?'Проверьте повторный замер и меры технолога. При необходимости дополните план.':
    item.tech?.returned?'Повторный контроль не пройден. Определите новые мероприятия и корректирующие действия.':measure?.description || (kind==='inspect' ? fields.instructions : '');
  return '<article class="card chart-card desk-priority'+(item.tech?.returned?' tech-return':'')+'"><div class="desk-priority-label">' + icon('scan') +
    'Следующее задание <span class="queue-deadline '+color+'">'+deadline+'</span></div><h2>'+escape(fields.product)+'</h2>' +
    '<p>'+escape(label)+'</p><dl class="desk-facts">'+facts.filter(([,value])=>value).map(([name,value])=>
      '<div><dt>'+name+'</dt><dd>'+escape(value)+'</dd></div>').join('')+'</dl>' +
    (instructions ? '<p class="desk-instructions">' + escape(instructions) + '</p>' : '') +
    '<div class="actions">'+queueAction(item,'button primary',action+' '+icon('arrow'))+'</div></article>';
}

function employeeDesk() {
  const {user,tasks,today} = controlData;
  const items = employeeQueue();
  const buckets = Object.fromEntries(Object.keys(deadlineTypes).map(key=>[key,0]));
  for (const item of items) buckets[queueDeadline(item.due)]++;
  const tiles = [
    ['all','Всего в очереди',fmt(items.length),'journal','lilac'],
    ['late','Просрочено',fmt(buckets.late),'defects','red'],
    ['today','На сегодня',fmt(buckets.today),'calendar','amber'],
    ['later',deadlineTypes.later[0],fmt(buckets.later),'clock','mint'],
    ['undated','Без срока',fmt(buckets.undated),'scan','muted']
  ];
  const filtered = deskFilter==='all' ? items : items.filter(item=>queueDeadline(item.due)===deskFilter);
  const completed = tasks.filter(task=>task.inspector_id===user.id && task.card?.date===today);
  const open = items.filter(item=>item.kind==='inspect').length;
  const measures = tasks.flatMap(task=>task.act?.measures || []).filter(measure=>measure.owner===user.id && measure.completed===today).length;
  const assigned=items.filter(i=>i.tech);
  const workload = ['techlead','designlead'].includes(user.role) ? [
    ['Ждут согласования',assigned.length],
    ['Из них повторно',assigned.filter(i=>i.tech.returned).length],
    ['Поступило сегодня',assigned.filter(i=>i.tech.received===today).length],
    ['Срок сегодня',assigned.filter(i=>i.due===today).length],
    ['Просрочено',assigned.filter(i=>queueDeadline(i.due)==='late').length]
  ] : ['tech','design'].includes(user.role) ? [
    ['На определении мер без возврата с контроля',assigned.filter(i=>i.task.act.route.stage===user.role && !i.tech.returned).length],
    ['После повторного контроля',assigned.filter(i=>i.tech.returned).length],
    ['Поступило сегодня в работу',assigned.filter(i=>i.tech.received===today).length],
    ['Мои мероприятия в работе',items.filter(i=>i.kind==='measure').length],
    ['Мер выполнено сегодня',measures]
  ] : [['Карт оформлено',completed.length],['Проверено, шт.',completed.reduce((sum,task)=>sum+task.card.checked,0)],
    ['Выявлено НП, шт.',completed.reduce((sum,task)=>sum+task.card.np,0)],['Мер выполнено',measures]];
  const daySummary = '<dl class="desk-totals">'+workload.map(([name,count])=>
    '<div><dt>'+name+'</dt><dd>'+fmt(count)+'</dd></div>').join('')+'</dl>' +
    (!specialistRoles.includes(user.role) && (completed.length || open) ? categoricalChart([['Карты оформлены сегодня',completed.length],
      ['Задания без карты',open]],['#63c7a6','#a69bfb'],'заданий') : '');
  return deskHeader(false) + (isShopMaster() ? masterDesk() : '') + deskKpis(tiles) + '<div class="employee-desk-grid"><div>' +
    deskPriority(items.find(item=>item.kind!=='issued') || items[0]) +
    reportCard('Мои задачи',fmt(filtered.length) + ' из ' + fmt(items.length) + ' · сначала ближайшие сроки',
      employeeQueueTable(filtered)) + '</div>' + reportCard('Мой день',day(today),daySummary) + '</div>';
}

function employeeSelect(label,key,allowed) {
  return '<label>' + label + '<select required name="' + key + '"><option value="">Выберите сотрудника</option>' +
    controlData.employees.filter(allowed).map(item=>'<option value="' + item.id + '">' + escape(item.name) +
    '</option>').join('') + '</select></label>';
}

function textField(label,name,{type='text',required=false,readOnly=false,value='',limit=500,min,max}={}) {
  const props = ' name="' + name + '"' + (required?' required':'') + ' maxlength="' + limit + '"' +
    (readOnly?' readonly':'') + (min===undefined?'':' min="'+min+'"') + (max===undefined?'':' max="'+max+'"');
  return '<label>' + label + (type==='textarea' ? '<textarea' + props + '>' + escape(value) + '</textarea>' :
    '<input type="' + type + '"' + props + ' value="' + escape(value) + '">') + '</label>';
}

function controlReport() {
  if (!data.shared) {
    return reportCard('Задания ОТК','Для работы с заданиями нужны именные учётные записи',
      empty('Администратор создаёт сотрудников на сервере. Порядок указан в README.'));
  }
  if (!controlData.user) return '<div class="loading">Загрузка заданий…</div>';
  const visible = controlData.tasks;
  const selected = controlData.tasks.find(task=>task.id===controlId);
  const worktabs = [
    ['all','Все задания'],
    ['mine','Мои задачи']
  ].map(([mode,label])=>controlButton(mode,label,'',mode===controlView)).join('');
  const tabs = '<div class="report-switch">' + worktabs + '</div>';
  if (controlView==='mine' && !selected) {
    const queue = employeeQueue();
    return tabs + reportCard('Мои задачи',fmt(queue.length) + ' поручений по вашей роли',employeeQueueTable(queue));
  }
  return selected ? '<div class="report-switch"><a class="button secondary" href="#desk">← На рабочий стол</a>'+
    '<a class="button secondary" href="#workflow">К заданиям</a></div>'+
    taskDetail(selected) : tabs + controlTaskRegistry(visible);
}

function repeatContext(task) {
  const parent=controlData.tasks.find(t=>t.id===task.repeat.parent);
  const rounds=parent?.act?.route?.rechecks || [];
  const index=rounds.findIndex(row=>row.task===task.id);
  return {parent,rounds:index<0?[]:rounds.slice(0,index+1),number:index+1};
}

function repeatTitle(task) {
  const {number}=repeatContext(task);
  return 'Повторный контроль'+(number?' № '+number:'');
}

function actCycleNumber(act) {
  const rounds=act.route.rechecks || [];
  const failed=rounds.at(-1)?.verdict==='Не соответствует';
  return Math.max(1,rounds.length+(failed?1:0),...act.measures.map(m=>(m.cycle ?? 0)+1));
}

function primaryReadings(card,serial) {
  const key=s=>normalize(s).replace(/^№\s*/,'');
  return (card?.measurements || []).flatMap(m=>['first','middle','last']
    .filter(k=>m[k+'_value'] && key(m[k])===key(serial))
    .map(k=>({parameter:m.parameter,tool:m.tool,fact:m[k+'_value']})));
}

function repeatFinding(round,issue,index) {
  return round.findings?.find(x=>x.index===index && normalize(x.serial)===normalize(issue.serial) && x.defect===issue.defect);
}

function ambiguousReading(issues,issue,readings) {
  return readings.length>1 || (readings.length && issues?.filter(x=>normalize(x.serial)===normalize(issue.serial)).length>1);
}

function readingHistory(task,issue,context,links=false) {
  const {parent,rounds}=context;
  const readings=primaryReadings(parent?.card,issue.serial);
  const title='Изделие № '+issue.serial+' · НП № '+(issue.index+1)+' · '+issue.defect;
  const ref=(id,date)=> (links?resultLink(id):'ОК-КРК-'+id)+(date?' · '+day(date):'');
  const line=(label,source,fact,tool,verdict,tone)=>'<div class="reading-step '+tone+'"><div><b>'+
    escape(label)+'</b><small>'+source+'</small></div><div><b>'+escape(fact || '—')+'</b><small>'+
    escape(tool || '')+'</small></div><strong>'+escape(verdict)+'</strong></div>';
  const primary=readings[0] || {};
  const ambiguous=ambiguousReading(parent?.act?.route?.issues,issue,readings);
  const initial=line('Первичный контроль',ref(task.repeat.parent,parent?.card?.date),
    ambiguous?'См. замеры изделия':primary.fact,ambiguous?'':[primary.parameter,primary.tool].filter(Boolean).join(' · '),
    'Не соответствует','failed');
  const details=ambiguous && readings.length?'<details><summary>Первичные замеры изделия по всем параметрам</summary>'+
    readings.map(m=>'<div>'+escape([m.parameter,m.fact,m.tool].filter(Boolean).join(' · '))+'</div>').join('')+'</details>':'';
  const checks=rounds.map((row,i)=>{
    const finding=repeatFinding(row,issue,issue.index);
    const label='После доработки № '+(i+1);
    if (!finding) return row.task===task.id && !task.card?
      line(label,'Задание № '+task.id,'','','Ожидается результат','pending'):'';
    return line(label,ref(row.task,row.date),finding.fact,finding.tool,
      finding.ok?'Соответствует':'Не соответствует',finding.ok?'passed':'failed');
  }).join('');
  return '<div class="reading-history"><b>'+escape(title)+'</b>'+initial+details+checks+'</div>';
}

function assignmentCard(task,actions,desk=false) {
  const {fields:f,repeat}=task;
  const section=(title,body)=>body?'<div class="job-row"><h3>'+title+'</h3><div>'+body+'</div></div>':'';
  const field=(title,value)=>value?'<div><strong>'+escape(title)+'</strong><span>'+escape(value)+'</span></div>':'';
  const group=(body,cls='')=>body?'<div class="job-data '+cls+'">'+body+'</div>':'';
  const extra=Object.keys(taskFields).filter(k=>!['product','operation','operation_no','mtp','standard','control_no','instructions'].includes(k))
    .map(k=>field(taskFields[k],f[k])).join('');
  const act=repeat || (task.act && {parent:task.id,number:task.act.number});
  const links=(task.request_id?requestLink(task.request_id):'')+
    (act?controlLink('controlActs/'+act.parent,'Акт '+act.number+' ›'):'');
  const header='<div class="job-bar"><b>Задание № '+task.id+'</b>'+
    (repeat?'<span>'+repeatTitle(task)+'</span>':'')+
    (links?'<div class="job-links">'+links+'</div>':'')+
    (desk?(task.started_at?'<small>В работе с '+escape(inspectorDateTime(task.started_at,true))+'</small>':'')+inspectorDueBadge(task.due):'')+'</div>';
  const people=group(field('Контролёр ОТК',task.assignee_name)+field('Срок контроля',day(task.due))+
    field('Проверить',fmt(task.check_quantity)+' из '+fmt(task.quantity)+' шт.'),'job-people');
  const operation='<b>'+escape(controlOperation(f))+'</b>'+group(field('Код МТП',f.mtp)+
    field('Документ',f.standard)+field('Контрольная операция',f.control_no),'job-inline');
  const issues=repeat?.issues || [];
  const scope=issues.length?issues.map(x=>'<div class="job-issue">'+
    escape(['Изделие № '+x.serial,x.defect,x.description].filter(Boolean).join(' · '))+'</div>').join('')+
    '<div class="job-text">После доработки проверьте каждое указанное несоответствие и внесите результат в карту.</div>':
    '<div class="job-text">'+escape(f.instructions || 'Нет дополнительных указаний')+'</div>';
  const context=repeat && repeatContext(task);
  const readings=section('История замеров',issues.map(x=>readingHistory(task,x,context,true)).join(''));
  const role=controlData.employees.find(p=>p.id===task.creator_id)?.role;
  const author=repeat?.review_issuer ? repeat.review_issuer+' · Инженер ОТК (пример)' : [task.creator,role==='engineer'?'Инженер ОТК':''].filter(Boolean).join(' · ');
  return '<section class="job-sheet">'+header+
    section('Задание',people)+section('ТМЦ','<b>'+escape(f.product)+'</b>'+group(extra,'job-inline'))+
    section('Операция',operation)+section('Контроль',scope)+readings+section('Выдал',escape(author))+
    (actions?'<div class="job-actions"><div class="actions">'+actions+'</div></div>':'')+'</section>';
}

function taskDetail(task, view='task') {
  const actor = controlData.user;
  const master = isSupplyViewer();
  const ownsTask = !master && actor && task.assignee===actor.id;
  const {card,act,fields} = task;
  const values = '<dl class="task-fields">' +
    Object.entries(fields).filter(([key,value])=>value && (!master || key!=='product')).map(([key,value])=>'<div><dt>' + taskFields[key] +
      '</dt><dd>' + escape(value) + '</dd></div>').join('') + '</dl>';
  const download = (kind,label)=>'<a class="button secondary" href="/api/workflow/' + task.id + '/' + kind +
    '.xlsx">' + icon('download') + label + '</a>';
  const cardBlock = card && view!=='act' ? '<div class="card-result"><span>Карта <b>ОК-КРК-' + task.id + '</b></span><span>Дата ' +
    day(card.date) + '</span><span>Проверено <b>' + fmt(card.checked) + '</b></span><span>НП <b>' + fmt(card.np) +
    '</b></span><span>' + escape(task.inspector) + '</span>' +
    (card.recorded_by?'<span>Запись внёс · '+escape(card.recorded_by)+'</span>':'')+
    (master ? outcome(card.np ? 'Не соответствует' : 'Соответствует') : '') + '</div>' +
    (task.repeat?'<p>'+controlLink('controlActs/'+task.repeat.parent,'Исходный акт '+task.repeat.number)+'</p>':'')+
    (card.defects.length ? '<p class="card-note">Дефекты: ' + escape(card.defects.join(', ')) + '</p>' : '') +
    (card.causes.length ? '<p class="card-note">Причины: ' + escape(card.causes.join(', ')) + '</p>' : '') +
    (card.description ? '<p class="card-note">' + escape(card.description) + '</p>' : '') +
    reportTable(measurementFields.map(([,label])=>label),
      card.measurements.map(line=>measurementFields.map(([key])=>escape(line[key] || '—')))) +
    (card.notes ? '<p class="card-note">' + escape(card.notes) + '</p>' : '') : empty('Ожидает оформления контролёром');
  const print = (kind,label)=>'<button type="button" class="button secondary" data-print="' + kind +
    '" data-task="' + task.id + '">' + icon('print') + label + '</button>';
  const canPrintLabel = canPrintDepartmentLabels() || (actor?.role==='inspector' && task.inspector_id===actor.id);
  const inspectionAction = ownsTask && actor.role==='inspector' && !task.started_at
    ? controlButton('start','Начать контроль',task.id,true)
    : controlButton('card','Оформить карту',task.id,true)+
      (ownsTask && actor.role==='inspector' ? controlButton('return-to-queue','Вернуть в очередь',task.id) : '');
  const controls = master ? '' : card ? '<div class="actions">' + (canPrintLabel ?
    (task.label_replaced_by?'Ярлык «НЕ БРАТЬ» снят после '+resultLink(task.label_replaced_by):print('label','Печать ярлыка 100 × 70 мм')) : '') +
    print('card','Печать карты') + download('card','Карта Excel') + '</div>' :
    ownsTask || canControl(task.repeat?'admin':'head') ? inspectionAction : '';
  const resultCard = reportCard('Карта результатов контроля',master ? escape(fields.product) : 'Результаты из задания ОТК',
    (master ? values : '')+cardBlock,view==='task' && !card?'':controls);
  if (view==='result') return resultCard;
  let actCard = '';
  if (card?.np && !act && !task.repeat) {
    actCard = reportCard('Акт операционного контроля','По карте выявлено несоответствие',
      empty('Акт по карте ещё не оформлен'),canAct('engineer') ?
        controlButton('act','Оформить акт ОК',task.id,true) : '');
  } else if (act) {
    const isOpen = act.status==='open';
    let actions = master ? '' : print('act','Печать акта') + download('act','Акт Excel');
    if (!act.route && isOpen && canControl('engineer','head')) {
      const stage = controlActStage(task);
      if (!act.route && stage.index===0) actions += controlButton('act-review','Перейти к определению мер',task.id);
      if (!act.route && stage.index<4 && !act.measures.some(measure=>!measure.completed)) {
        actions += controlButton('act-submit','Передать на утверждение',task.id);
      }
      actions += controlButton('measure','Назначить меру',task.id);
    }
    if (!act.route && isOpen && (ownsTask || canControl('engineer','head'))) actions += controlButton('recheck','Повторный контроль',task.id);
    if (!act.route && isOpen && canControl('head')) actions += controlButton('approve','Утвердить акт',task.id,true);
    const measures = reportTable(['Вид','Код дефекта','Причина','Мера','Исполнитель','Срок','Результат',master?'Выполнено':'Действие'],
      act.measures.map(measure=>[
        measure.kind==='design'?'Конструкторская':'Технологическая',escape(measure.defect || '—'),
        escape(measure.cause || '—'),escape(measure.description),escape(measure.name),day(measure.due),
        escape(measure.result || '—'),!master && isOpen && !measure.completed && (actor?.id===measure.owner || canControl('head')) ?
          controlButton('measure-result','Внести результат',task.id+'-'+measure.id) : escape(measure.completed ? day(measure.completed) : '—')
      ]));
    actCard = act.route ? actEditor(task,actions) : reportCard('Акт ОК № ' + escape(act.number),
      day(act.issued) + ' · ' + (act.status==='approved' ? 'Утверждён · ' + escape(act.decision) : 'В работе'),
      (act.recheck ? '<div class="card-note">Повторный контроль: ' + escape(act.recheck) + '</div>' : '') + (act.route && !act.measures.length ? '' : measures) +
        (!act.route && act.history?.length ? '<h3>История действий по акту</h3>' + reportTable(['Дата','Сотрудник','Действие'],act.history.map(event=>[
          day(event.at.slice(0,10)),escape(event.actor),escape(event.action)
        ])) : ''),
      actions ? '<div class="actions">' + actions + '</div>' : '');
  }
  if (view==='act') return actCard;
  return '<div id="task-detail" tabindex="-1">' +
    assignmentCard(task,card?'':controls)+operationRisk(fields,task.entry,{assignment:task})+
    '<div id="task-card" tabindex="-1">' + resultCard +
    '</div>' + (actCard ? '<div id="task-act" tabindex="-1">' + actCard + '</div>' : '') + '</div>';
}

function instrumentField(name) {
  return '<div class="si-field"><label>Инструмент<input type="hidden" name="'+name+'"></label>'+
    '<details><summary>Выберите инструмент</summary><div class="si-picker">'+
    '<input type="search" aria-label="Поиск инструмента" placeholder="Название или заводской №">'+
    '<div class="si-options"></div></div></details><small aria-live="polite"></small></div>';
}

function bindInstruments(root) {
  const form=root.closest('form');
  const catalog=[...(data.instruments || [])];
  if (data.training_tool) catalog.unshift({label:data.training_tool,training:true});
  function state(item) {
    if (item.training) return ['Только для проверки',true];
    if (item.status!=='В эксплуатации') return [item.status,false];
    if (item.due==='') return ['МК не требуется',true];
    if (!item.due) return ['Нет даты МК',false];
    const valid=item.due>=form.elements.date.value;
    return [(valid?'МК до ':'МК просрочен · ')+day(item.due),valid];
  }
  function show(field) {
    const query=normalize(field.querySelector('[type=search]').value).replace(/\s/g,'');
    const used=new Set([...root.querySelectorAll('.si-field [type=hidden]')].map(el=>el.value));
    const options=catalog.map((item,index)=>({item,index})).filter(({item})=>
      normalize(item.label).replace(/\s/g,'').includes(query))
      .sort((a,b)=>Number(used.has(b.item.label))-Number(used.has(a.item.label)));
    field.querySelector('.si-options').innerHTML='<button type="button" data-si="">Убрать инструмент</button>'+
      (options.map(({item,index})=>{
        const [note,valid]=state(item);
        return '<button type="button" data-si="'+index+'"'+(valid?'':' disabled')+'>'+escape(item.label)+
          '<small>'+(used.has(item.label)?'Выбран в карте · ':'')+escape(note)+'</small></button>';
      }).join('') || '<p>Нет совпадений</p>');
  }
  function update(field,item) {
    field.querySelector('[type=hidden]').value=item?.label || '';
    field.querySelector('summary').textContent=item?.label || 'Выберите инструмент';
    const [note,ok]=item?state(item):['',true];
    const status=field.querySelector(':scope > small');
    status.textContent=note;
    status.classList.toggle('red',!ok);
  }
  root.addEventListener('toggle',event=>{
    const details=event.target;
    if (!details.open || !details.matches('.si-field details')) return;
    root.querySelectorAll('.si-field details[open]').forEach(other=>{if(other!==details) other.open=false;});
    const search=details.querySelector('input');
    search.value='';
    show(details.closest('.si-field'));
    search.focus();
  },true);
  root.addEventListener('input',event=>{
    if (event.target.matches('.si-picker input')) show(event.target.closest('.si-field'));
  });
  root.addEventListener('keydown',event=>{
    if (event.target.matches('.si-picker input') && event.key==='Enter') event.preventDefault();
  });
  root.addEventListener('click',event=>{
    const choice=event.target.closest('[data-si]');
    if (!choice) return;
    const field=choice.closest('.si-field');
    update(field,catalog[choice.dataset.si]);
    field.querySelector('details').open=false;
    field.querySelector('summary').focus();
  });
  form.elements.date.addEventListener('change',()=>{
    for (const field of root.querySelectorAll('.si-field')) {
      update(field,catalog.find(item=>item.label===field.querySelector('[type=hidden]').value));
      if (field.querySelector('details').open) show(field);
    }
  });
}

function controlMeasurement(index,operation='') {
  return '<fieldset class="measurement-line"><legend>Параметр ' + (index+1) + '</legend><div class="form-grid">' +
    measurementFields.map(([key,label])=>{
      if (key==='tool') return instrumentField('tool-'+index);
      const multiple = ['middle','middle_value'].includes(key);
      return textField(label + (multiple ? ' (по одному на строку)' : ''),key+'-'+index,{
        required:key==='parameter',type:multiple || ['np_parts','np_decisions','note'].includes(key) ? 'textarea' : 'text',
        value:key==='operation_no' ? operation : '',limit:1000});
    }).join('') + '</div></fieldset>';
}

function repeatCard(task,today) {
  const {number,issues}=task.repeat;
  const context=repeatContext(task);
  auxiliaryDialog('Карта результатов контроля по заданию № '+task.id,
    '<div class="entry-form"><p class="entry-task">Повторный контроль · '+escape(number)+' · '+escape(task.fields.product)+'</p>'+
    entrySection('Объём и результаты контроля','quantity',
      textField('Дата контроля','date',{type:'date',required:true,value:today})+
      textField('Проверено, шт.','checked',{readOnly:true,value:task.check_quantity})+
      textField('Количество НП, шт.','np',{readOnly:true,value:'—'}))+
    entrySection('Измерения по несоответствиям','control','<div class="entry-wide" id="repeat-findings">'+
      issues.map((x,i)=>'<fieldset class="measurement-line"><legend>Изделие № '+escape(x.serial)+' · НП № '+(x.index+1)+
        ' · '+escape(x.defect)+'</legend><p>'+escape(x.description)+'</p>'+readingHistory(task,x,context)+'<div class="form-grid">'+
        instrumentField('tool'+i)+textField('Фактический результат','fact'+i,{required:true,limit:1000})+
        '<label>Заключение<select required name="verdict'+i+'"><option value="">Выберите заключение</option>'+
        '<option value="yes">Соответствует</option><option value="no">Не соответствует</option></select></label></div></fieldset>').join('')+'</div>')+
    entrySection('Примечание','notes',textField('Примечание','notes',{type:'textarea',limit:3000}))+'</div>',
    form=>postJSON('workflow/'+task.id+'/card',{date:form.get('date'),notes:form.get('notes'),
      findings:issues.map((_,i)=>({fact:form.get('fact'+i),tool:form.get('tool'+i),ok:form.get('verdict'+i)==='yes'}))}));
  const root=$('#repeat-findings');
  bindInstruments(root);
  root.onchange=()=>{
    const picks=[...root.querySelectorAll('select')];
    root.closest('form').elements.np.value=picks.every(el=>el.value)?
      new Set(issues.filter((_,i)=>picks[i].value==='no').map(x=>x.serial.toLowerCase())).size:'—';
  };
}

function createControlCard(task) {
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'});
  if (task.repeat) return repeatCard(task,today);
  let count=1;
  auxiliaryDialog('Карта результатов контроля по заданию № ' + task.id,
    '<div class="entry-form"><p class="entry-task">'+escape(task.fields.product)+
    (task.fields.operation?' · '+escape(task.fields.operation):'')+'</p>'+operationRisk(task.fields)+
    entrySection('Объём и результаты контроля','quantity',textField('Дата контроля','date',{type:'date',required:true,value:today}) +
    textField('Проверено, шт.','checked',{type:'number',required:true,min:1,max:task.check_quantity,value:task.check_quantity}) +
    textField('Количество НП, шт.','np',{type:'number',required:true,value:0}))+
    entrySection('Несоответствия','act',textField('Описание несоответствия','description',{type:'textarea',limit:16000}))+
    entrySection('Измерения','control','<div id="measurement-lines" class="entry-wide">' +
    controlMeasurement(0,task.fields.operation_no) + '</div>'+
    '<button type="button" class="button secondary" id="more-measurements">Добавить параметр</button>')+
    entrySection('Примечание','notes',textField('Примечание','notes',{type:'textarea',limit:3000}))+'</div>',
    form=>{
      const values=Object.fromEntries(form);
      const measurements=Array.from({length:count},(_,i)=>Object.fromEntries(measurementFields.map(([key])=>[key,values[key+'-'+i]])));
      return postJSON('workflow/'+task.id+'/card',{
        date:values.date,checked:Number(values.checked),np:Number(values.np),description:values.description,notes:values.notes,measurements
      });
    });
  bindInstruments($('#measurement-lines'));
  $('#more-measurements').onclick=()=>{
    $('#measurement-lines').insertAdjacentHTML('beforeend',controlMeasurement(count,task.fields.operation_no));
    count++;
    if (count>=36) $('#more-measurements').disabled=true;
  };
}

function controlMutation(title,task,action,body,extras={}) {
  auxiliaryDialog(title,'<div class="form-grid">' + body + '</div>',form=>{
    const values=Object.fromEntries(form);
    if (values.assignee) values.assignee=Number(values.assignee);
    return postJSON('workflow/'+task.id+'/'+action,{...values,...extras});
  });
}

function focusControlRoute() {
  if (!controlId) return;
  const [, ,step, measureId] = location.hash.slice(1).split('/');
  const measure = step==='measure' && /^[1-9]\d*$/.test(measureId)
    ? $('[data-control="measure-result"][data-id="'+controlId+'-'+measureId+'"]') : null;
  const target = measure || (step==='card' ? $('.job-actions [data-control]') || $('#task-card') : step==='act' || step==='measure' ? $('#task-act') : null)
    || $('#task-detail');
  if (target) {
    if (step) target.scrollIntoView({block:'start'});
    target.focus({preventScroll:true});
  }
}

function handleControl(action, id) {
  if (action==='all' || action==='mine') {
    controlView=action;
    controlId=null;
    if (location.hash!=='#workflow') location.hash='workflow';
    else render();
    return;
  }
  const [taskId,measure] = String(id).split('-').map(Number);
  const task = controlData.tasks.find(item=>item.id===taskId);
  if (!task) return;
  if (action==='open') {
    controlId=task.id;
    render();
    $('#task-detail').scrollIntoView({block:'start'});
  }
  if (action==='card') createControlCard(task);

  if (action==='act') controlMutation('Оформить акт ОК',task,action,
    '<p>Задание № ' + task.id + ' · Несоответствующая продукция: ' + fmt(task.card.np) + ' шт.</p>'+
    actChoice('Направление производства','direction',['ЗРА','КиГО'],task.fields.direction));
  if (action==='act-review' || action==='act-submit') {
    controlMutation(action==='act-review'?'Определение мер':'Передать акт на утверждение',task,action,
      '<p>Акт ОК № '+escape(task.act.number)+'</p>');
  }
  if (action==='measure') controlMutation('Назначить корректирующую меру',task,action,
    '<label>Вид<select name="kind"><option value="technical">Технологическая</option><option value="design">Конструкторская</option></select></label>' +
    '<label>Код дефекта<select name="defect"><option value="">Общая мера по акту</option>' +
    task.card.defects.map(code=>'<option>' + escape(code) + '</option>').join('') + '</select></label>' +
    employeeSelect('Ответственный','assignee',()=>true) + textField('Срок','due',{type:'date',required:true}) +
    textField('Причина отклонения','cause',{type:'textarea',limit:3000}) +
    textField('Описание меры','description',{type:'textarea',required:true,limit:6000}));
  const assignedMeasure=task.act?.measures.find(m=>m.id===measure);
  if (action==='delegate' && assignedMeasure) return controlMutation('Передать поручение',task,action,
    '<label>Новый исполнитель<select required name="assignee">'+executorOptions(null,assignedMeasure.owner)+'</select></label>'+
    textField('Причина передачи','reason',{required:true}),{measure});
  if (action==='measure-result' && task.act.route && assignedMeasure) return controlMutation('Выполнить мероприятие · '+escape(task.act.number),task,action,
    '<p>'+escape(assignedMeasure.description)+'<br><small>Исполнитель · '+escape(assignedMeasure.name)+'</small></p>'+textField('Результат','result',{type:'textarea',required:true,limit:6000})+
    (assignedMeasure.due<controlData.today?textField('Причина просрочки','delay',{type:'textarea',required:true,limit:1000}):''),{measure});
  if (action==='measure-result' || action==='recheck') controlMutation(
    action==='recheck' ? 'Повторный контроль' : 'Результат корректирующей меры',task,action,
    textField('Результат','result',{type:'textarea',required:true,limit:6000,
      value:action==='recheck' ? task.act.recheck : ''}), action==='measure-result' ? {measure} : {});
  if (action==='approve') controlMutation('Утвердить акт ОК',task,action,
    '<label>Решение по акту<select required name="decision"><option value="">Выберите решение</option>' +
    ['Допустить','Доработать','Брак'].map(text=>'<option>'+text+'</option>').join('') + '</select></label>');
}

function actChoice(label,name,choices,value='') {
  return '<label>'+escape(label)+'<select required name="'+name+'"><option value="">Выберите</option>'+
    choices.map(item=>'<option'+(value===item?' selected':'')+'>'+escape(item)+'</option>').join('')+'</select></label>';
}

function actNotices() {
  const notices=controlData.tasks.filter(t=>t.act?.route?.notices.length);
  if (!notices.length) return '';
  return '<details class="act-log"><summary>Уведомления по актам · '+notices.length+'</summary>'+
    notices.map(t=>'<article>'+actLink(t)+' · '+escape(t.fields.product)+' · '+escape(t.act.route.notices.at(-1))+
      ' ('+t.act.route.notices.length+')</article>').join('')+'</details>';
}
