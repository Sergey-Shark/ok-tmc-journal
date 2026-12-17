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
  panel.innerHTML = '<section class="card chart-card login-card"><h1>Вход в журнал ОК</h1>' +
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

function canControl(...roles) {
  return controlData.user && (controlData.user.role==='admin' || roles.includes(controlData.user.role));
}

function controlStatus(task) {
  if (!task.card) return task.started_at ? 'В работе' : 'Задание выдано';
  if (!task.card.np) return 'Контроль завершён';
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
  later:['Срок впереди','mint'],
  undated:['Без срока','muted']
};

function queueDeadline(due,today=controlData.today) {
  if (!due) return 'undated';
  if (due<today) return 'late';
  return due===today ? 'today' : 'later';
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
    if (task.card?.np && !task.act && (own || isLead || user.role==='engineer')) {
      items.push({task,kind:'act',due:''});
    }
    if (task.act?.status!=='open') continue;
    for (const measure of task.act.measures) {
      if (measure.owner===user.id && !measure.completed) items.push({task,kind:'measure',due:measure.due,measure});
    }
    if (task.act.route?.options.some(o=>o.target!=='amend')) items.push({task,kind:'route',due:''});
    if (!task.act.route && isLead && task.act.measures.every(measure=>measure.completed)) items.push({task,kind:'approve',due:''});
  }
  return items.sort((a,b)=>(a.due || '9999').localeCompare(b.due || '9999') || b.task.id-a.task.id);
}

function queueLink({task,kind,measure}) {
  if (kind==='route') return '#controlActs/'+task.id;
  const target = kind==='inspect' ? '/card' : kind==='measure' ? '/measure/'+measure.id :
    ['act','approve'].includes(kind) ? '/act' : '';
  return '#workflow/'+task.id+target;
}

function employeeQueueTable(items, department = false) {
  if (!items.length) return empty('В этой очереди пока нет поручений');
  const headers = department ? ['ТМЦ и поручение','Срок','Действие'] :
    ['Поручение','ТМЦ и операция','Документ','Срок','Отметка','Действие'];
  return reportTable(headers,items.map(item=>{
    const {task,kind,due,measure} = item;
    const [label,action,glyph,tone] = queueTypes[kind];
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
        '<a class="text-button" href="'+(inspectOnly ? '#workflow/'+task.id : queueLink(item))+'">' +
          (inspectOnly ? 'Открыть задание' : action) + '</a>'
      ];
    }
    return [
      '<span class="queue-kind ' + tone + '">' + icon(glyph) + escape(label) + '</span>',
      '<span class="queue-product">' + escape(task.fields.product) + '</span>' +
        (measure ? '<small class="queue-detail" title="' + escape(measure.description) + '">' + escape(measure.description) + '</small>'
          : details ? '<small class="queue-detail">' + escape(details) + '</small>' : ''),
      '<span class="queue-reference">' + escape(task.act ? task.act.number : 'Задание № '+task.id) + '</span>',
      '<span class="queue-date">' + day(due) + '</span>',
      '<span class="queue-deadline ' + color + '">' + deadline + '</span>',
      '<a class="text-button queue-go" href="' + queueLink(item) + '">' + action + ' ' + icon('arrow') + '</a>'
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
    [['department','Начальник ОТК'],['controllers','Контролёры и ярлыки'],['employee','Сотрудник']].map(([key,label])=>{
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
    '</span><div><strong>' + escape(user.name) + '</strong><p>' + escape(user.role_label) + ' · ' + day(today) +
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
  const [label,action] = queueTypes[kind];
  const [deadline,color] = deadlineTypes[queueDeadline(due)];
  const fields = task.fields;
  const facts = [['Задание','№ '+task.id],['Операция',fields.operation],['Участок',fields.area],
    ['В партии',fmt(task.quantity)+' шт.'],['Срок',due && day(due)]];
  const instructions = measure?.description || (kind==='inspect' ? fields.instructions : '');
  return '<article class="card chart-card desk-priority"><div class="desk-priority-label">' + icon('scan') +
    'Следующее задание <span class="queue-deadline '+color+'">'+deadline+'</span></div><h2>'+escape(fields.product)+'</h2>' +
    '<p>'+label+'</p><dl class="desk-facts">'+facts.filter(([,value])=>value).map(([name,value])=>
      '<div><dt>'+name+'</dt><dd>'+escape(value)+'</dd></div>').join('')+'</dl>' +
    (instructions ? '<p class="desk-instructions">' + escape(instructions) + '</p>' : '') +
    '<div class="actions"><a class="button primary" href="'+queueLink(item)+'">'+action+' '+icon('arrow')+'</a></div></article>';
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
    ['later','Срок впереди',fmt(buckets.later),'clock','mint'],
    ['undated','Без срока',fmt(buckets.undated),'scan','muted']
  ];
  const filtered = deskFilter==='all' ? items : items.filter(item=>queueDeadline(item.due)===deskFilter);
  const completed = tasks.filter(task=>task.inspector_id===user.id && task.card?.date===today);
  const open = items.filter(item=>item.kind==='inspect').length;
  const measures = tasks.flatMap(task=>task.act?.measures || []).filter(measure=>measure.owner===user.id && measure.completed===today).length;
  const workload = [['Карт оформлено',completed.length],['Проверено, шт.',completed.reduce((sum,task)=>sum+task.card.checked,0)],
    ['Выявлено НП, шт.',completed.reduce((sum,task)=>sum+task.card.np,0)],['Мер выполнено',measures]];
  const daySummary = '<dl class="desk-totals">'+workload.map(([name,count])=>
    '<div><dt>'+name+'</dt><dd>'+fmt(count)+'</dd></div>').join('')+'</dl>' +
    (completed.length || open ? categoricalChart([['Карты оформлены сегодня',completed.length],
      ['Задания без карты',open]],['#63c7a6','#a69bfb'],'заданий') : '');
  return deskHeader(false) + deskKpis(tiles) + '<div class="employee-desk-grid"><div>' +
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

function taskDetail(task, view='task') {
  const actor = controlData.user;
  const master = isMaster();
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
    (master ? outcome(card.np ? 'Не соответствует' : 'Соответствует') : '') + '</div>' +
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
  const controls = master ? '' : card ? '<div class="actions">' + (canPrintLabel ? print('label','Печать ярлыка 100 × 70 мм') : '') +
    print('card','Печать карты') + download('card','Карта Excel') + '</div>' :
    ownsTask || canControl('head') ? inspectionAction : '';
  const resultCard = reportCard('Карта результатов контроля',master ? escape(fields.product) : 'Результаты из задания ОТК',
    (master ? values : '')+cardBlock,controls);
  if (view==='result') return resultCard;
  let actCard = '';
  if (card?.np && !act) {
    actCard = reportCard('Акт операционного контроля','По карте выявлено несоответствие',
      empty('Акт по карте ещё не оформлен'),ownsTask || canControl('engineer','head') ?
        controlButton('act','Оформить акт ОК',task.id,true) : '');
  } else if (act) {
    const isOpen = act.status==='open';
    let actions = master ? '' : print('act','Печать акта') + download('act','Акт Excel');
    if (isOpen && canControl('engineer','head')) {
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
    actCard = reportCard('Акт ОК № ' + escape(act.number),
      day(act.issued) + ' · ' + (act.status==='approved' ? 'Утверждён · ' + escape(act.decision) : 'В работе'),
      actPath(task) + (act.recheck ? '<div class="card-note">Повторный контроль: ' + escape(act.recheck) + '</div>' : '') + (act.route && !act.measures.length ? '' : measures) +
        (!act.route && act.history?.length ? '<h3>История действий по акту</h3>' + reportTable(['Дата','Сотрудник','Действие'],act.history.map(event=>[
          day(event.at.slice(0,10)),escape(event.actor),escape(event.action)
        ])) : ''),
      actions ? '<div class="actions">' + actions + '</div>' : '');
  }
  if (view==='act') return actCard;
  return '<div id="task-detail" tabindex="-1">' + reportCard('Задание № ' + task.id,'Контролёр: ' + escape(task.assignee_name) +
    ' · Срок: ' + day(task.due) + ' · В партии: ' + fmt(task.quantity) + ' · Проверить: ' + fmt(task.check_quantity),
    values + operationRisk(fields,task.entry), task.request_id ?
      '<a class="button secondary" href="#requests/'+task.request_id+'">Заявка № '+task.request_id+'</a>' : '') +
    '<div id="task-card" tabindex="-1">' + resultCard +
    '</div>' + (actCard ? '<div id="task-act" tabindex="-1">' + actCard + '</div>' : '') + '</div>';
}

function controlMeasurement(index,operation='') {
  return '<fieldset class="measurement-line"><legend>Параметр ' + (index+1) + '</legend><div class="form-grid">' +
    measurementFields.map(([key,label])=>{
      const multiple = ['middle','middle_value'].includes(key);
      return textField(label + (multiple ? ' (по одному на строку)' : ''),key+'-'+index,{
        required:key==='parameter',type:multiple || ['np_parts','np_decisions','note'].includes(key) ? 'textarea' : 'text',
        value:key==='operation_no' ? operation : '',limit:1000});
    }).join('') + '</div></fieldset>';
}

function createControlCard(task) {
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'});
  let count=1;
  auxiliaryDialog('Карта результатов контроля по заданию № ' + task.id,
    '<div class="entry-form"><p class="entry-task">'+escape(task.fields.product)+
    (task.fields.operation?' · '+escape(task.fields.operation):'')+'</p>'+operationRisk(task.fields)+
    entrySection('Объём и результаты контроля','quantity',textField('Дата контроля','date',{type:'date',required:true,value:today}) +
    textField('Проверено, шт.','checked',{type:'number',required:true,min:1,max:task.check_quantity,value:task.check_quantity}) +
    textField('Количество НП, шт.','np',{type:'number',required:true,value:0}))+
    entrySection('Несоответствия','act',textField('Коды дефектов через запятую','defects') +
    textField('Коды причин через запятую','causes') +
    textField('Описание несоответствия','description',{type:'textarea',limit:16000}))+
    entrySection('Измерения','control','<div id="measurement-lines" class="entry-wide">' +
    controlMeasurement(0,task.fields.operation_no) + '</div>'+
    '<button type="button" class="button secondary" id="more-measurements">Добавить параметр</button>')+
    entrySection('Примечание','notes',textField('Примечание','notes',{type:'textarea',limit:3000}))+'</div>',
    form=>{
      const values=Object.fromEntries(form);
      const measurements=Array.from({length:count},(_,i)=>Object.fromEntries(measurementFields.map(([key])=>[key,values[key+'-'+i]])));
      return postJSON('workflow/'+task.id+'/card',{
        date:values.date,checked:Number(values.checked),np:Number(values.np),defects:values.defects,
        causes:values.causes,description:values.description,notes:values.notes,measurements
      });
    });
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
  const target = measure || (step==='card' ? $('#task-card') : step==='act' || step==='measure' ? $('#task-act') : null)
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
  if (action==='route') return routeDialog(task,measure);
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
  if (action==='measure-result' || action==='recheck') controlMutation(
    action==='recheck' ? 'Повторный контроль' : 'Результат корректирующей меры',task,action,
    textField('Результат','result',{type:'textarea',required:true,limit:6000,
      value:action==='recheck' ? task.act.recheck : ''}), action==='measure-result' ? {measure} : {});
  if (action==='approve') controlMutation('Утвердить акт ОК',task,action,
    '<label>Решение по акту<select required name="decision"><option value="">Выберите решение</option>' +
    ['Допустить','Доработать','Брак','Решение факультативно'].map(text=>'<option>'+text+'</option>').join('') + '</select></label>');
}

function actChoice(label,name,choices,value='') {
  return '<label>'+escape(label)+'<select required name="'+name+'"><option value="">Выберите</option>'+
    choices.map(item=>'<option'+(value===item?' selected':'')+'>'+escape(item)+'</option>').join('')+'</select></label>';
}

function routeDialog(task,index) {
  const route=task.act.route, option=route.options[index];
  if (!option) return;
  const design=route.stage==='design' && option.target==='designlead';
  const source=design && route.events.slice().reverse().find(e=>
    e.stage==='tech' && e.values.cause && e.values.actions);
  const preset=source ? {...source.values,decision:route.decision} : {};
  const hint=source ? '<p class="act-source">Причина и мероприятия из решения ОГТ. Проверьте данные и при необходимости дополните их. Исходная запись ОГТ сохранится.</p>' : '';
  const fields=option.fields.map(key=>key==='decision' ?
    actChoice(route.fields[key],key,route.decisions,preset.decision) :
    textField(route.fields[key],key,{value:preset[key] || '',type:key==='term'?'date':key==='cost'?'text':'textarea',required:true,limit:3000})).join('');
  auxiliaryDialog(escape(option.label),'<p>'+escape(task.act.number)+' · '+escape(task.fields.product)+' · '+route.direction+'</p>'+hint+
    '<div class="act-inputs">'+fields+textField('Комментарий (необязательно)','note',{type:'textarea',limit:3000})+'</div>',
    form=>postJSON('workflow/'+task.id+'/route',{...Object.fromEntries(form),target:option.target,version:route.events.length}),
    {submitLabel:escape(option.label)});
}

function actPath(task) {
  const r=task.act.route;
  if (!r) return '';
  const last=r.events.at(-1);
  const steps=r.groups.map((label,i)=>{
    const skip=i===3 && !r.reworked && r.decision && r.decision!=='Доработать' && r.index>=2;
    const done=i<r.index || r.stage==='done', now=i===r.index && !done;
    return '<div class="'+(skip?'skip':done?'done':now?'now':'')+'"><b>'+
      (skip?'':done?'✓ ':now?'● ':'')+label+'</b><small>'+
      (skip?'Не требуется':done?'Завершено':now?'Сейчас':'Ожидает')+'</small></div>';
  }).join('');
  const buttons=r.options.map((o,i)=>controlButton('route',escape(o.label),task.id+'-'+i,!o.back && !i)).join('');
  const decisions=['tech','design','design_again'].map(stage=>r.events.slice().reverse()
    .find(e=>e.stage===stage && e.values.decision)).filter(Boolean);
  const cards=decisions.map(e=>'<article><small>'+escape(e.title)+' · '+escape(e.actor)+'</small><h4>'+
    escape(e.values.decision)+'</h4>'+escape(e.values.cause || e.values.opinion)+
    (e.values.actions?'<div>Меры · '+escape(e.values.actions)+'</div>':'')+'</article>').join('');
  const records=r.events.slice().reverse().map(e=>{
    const details=Object.entries(e.values).map(([key,val])=>'<div><b>'+escape(r.fields[key])+'</b> · '+escape(val)+'</div>').join('');
    return '<article class="'+(e.back?'returned':'')+'"><small>'+escape(e.role)+' · '+escape(e.actor)+' · '+
      new Date(e.at).toLocaleString('ru-RU')+'</small><h4>'+escape(e.title)+' → '+escape(e.action)+'</h4>'+details+'</article>';
  });
  return '<div class="act-path">'+steps+'</div><div class="act-current"><div><small>'+r.direction+' · БП v.11</small><h3>'+
    escape(r.label)+'</h3>'+escape(r.owners.join(' / ') || task.act.approver || '')+'</div>'+
    (r.decision?'<strong>'+escape(r.decision)+'</strong>':'')+'<div class="actions">'+buttons+'</div></div>'+
    (last?.values.reason?'<div class="act-reason">Замечания · '+escape(last.values.reason)+'</div>':'')+
    (cards?'<div class="act-log act-decisions">'+cards+'</div>':'')+
    (records.length && !decisions.includes(last)?'<div class="act-log">'+records[0]+'</div>':'')+
    '<details class="act-log"><summary>История согласования · '+(records.length+1)+'</summary>'+
    records.join('')+'<article>'+day(task.act.issued)+' · '+escape(task.act.author)+' · Оформлен акт ОК</article></details>';
}

function actNotices() {
  const notices=controlData.tasks.filter(t=>t.act?.route?.notices.length);
  if (!notices.length) return '';
  return '<details class="act-log"><summary>Уведомления по актам · '+notices.length+'</summary>'+
    notices.map(t=>'<article>'+actLink(t)+' · '+escape(t.fields.product)+' · '+escape(t.act.route.notices.at(-1))+
      ' ('+t.act.route.notices.length+')</article>').join('')+'</details>';
}
