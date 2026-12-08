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
let controlData = {tasks:[],employees:[],user:null};
let controlView = 'all';
let controlId = null;
let deskFilter = 'all';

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
}

function controlButton(action,label,id='',primary=false) {
  return '<button class="button ' + (primary?'primary':'secondary') + '" data-control="' + action + '" data-id="' +
    escape(id) + '">' + label + '</button>';
}

function canControl(...roles) {
  return controlData.user && (controlData.user.role==='admin' || roles.includes(controlData.user.role));
}

function controlStatus(task) {
  if (!task.card) return 'Задание выдано';
  if (!task.card.np) return 'Контроль завершён';
  if (!task.act) return 'Требуется акт ОК';
  return task.act.status==='approved' ? 'Акт утверждён' : 'Акт в работе';
}

const queueTypes = {
  inspect: ['Карта контроля','Оформить карту','scan','lilac'],
  act: ['Акт ОК','Оформить акт','journal','lilac'],
  measure: ['Корректирующая мера','Внести результат','check','mint'],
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
    if (isLead && task.act.measures.every(measure=>measure.completed)) items.push({task,kind:'approve',due:''});
  }
  return items.sort((a,b)=>(a.due || '9999').localeCompare(b.due || '9999') || b.task.id-a.task.id);
}

function queueLink({task,kind,measure}) {
  const target = kind==='inspect' ? '/card' : kind==='measure' ? '/measure/'+measure.id :
    ['act','approve'].includes(kind) ? '/act' : '';
  return '#workflow/'+task.id+target;
}

function employeeQueueTable(items) {
  if (!items.length) return empty('В этой очереди пока нет поручений');
  return reportTable(['Поручение','ТМЦ и операция','Документ','Срок','Отметка','Действие'],items.map(item=>{
    const {task,kind,due,measure} = item;
    const [label,action,glyph,tone] = queueTypes[kind];
    const [deadline,color] = deadlineTypes[queueDeadline(due)];
    const details = [task.fields.mtp && 'МТП '+task.fields.mtp,task.fields.operation].filter(Boolean).join(' · ');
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

function employeeDesk() {
  if (!controlData.user) return '<div class="loading">Загрузка рабочего стола…</div>';
  const items = employeeQueue();
  const buckets = Object.fromEntries(Object.keys(deadlineTypes).map(key=>[key,0]));
  for (const item of items) buckets[queueDeadline(item.due)]++;
  const tiles = [
    ['all','Всего в очереди',items.length,'journal','lilac'],
    ['late','Просрочено',buckets.late,'defects','red'],
    ['today','На сегодня',buckets.today,'calendar','amber'],
    ['later','Срок впереди',buckets.later,'clock','mint'],
    ['undated','Без срока',buckets.undated,'scan','muted']
  ];
  const filtered = deskFilter==='all' ? items : items.filter(item=>queueDeadline(item.due)===deskFilter);
  const summary = '<div class="queue-kpis">' + tiles.map(([key,label,count,glyph,color])=>
    '<button class="queue-kpi ' + color + '" type="button" data-desk-filter="' + key +
    '" aria-pressed="' + (deskFilter===key) + '"><span class="queue-kpi-icon">' + icon(glyph) +
    '</span><span class="queue-kpi-label">' + label + '</span><strong>' + fmt(count) + '</strong></button>').join('') + '</div>';
  const initials = controlData.user.name.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('');
  return '<div class="desk-identity"><span class="desk-avatar" aria-hidden="true">' + escape(initials) +
    '</span><div><strong>' + escape(controlData.user.name) + '</strong><p>' + escape(controlData.user.role_label) +
    '</p></div><div class="actions"><button type="button" class="button secondary" data-work-refresh>Обновить</button>' +
    '<a class="button primary" href="#workflow">' + icon('journal') + 'Все задания ОТК</a></div></div>' + summary +
    reportCard('Мои задачи',fmt(filtered.length) + ' из ' + fmt(items.length) + ' · сначала ближайшие сроки',
      employeeQueueTable(filtered));
}

function employeeSelect(label,key,allowed) {
  return '<label>' + label + '<select required name="' + key + '"><option value="">Выберите сотрудника</option>' +
    controlData.employees.filter(allowed).map(item=>'<option value="' + item.id + '">' + escape(item.name) +
    '</option>').join('') + '</select></label>';
}

function textField(label,name,{type='text',required=false,value='',limit=500}={}) {
  const props = ' name="' + name + '"' + (required?' required':'') + ' maxlength="' + limit + '"';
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
  return tabs +
    reportCard('Задания ОТК','Задание, карта результатов контроля и акт связаны в общей базе',
      reportTable(['Задание','ТМЦ','МТП','Производственная операция','Контролёр','Срок','Этап','Акт ОК'],
        visible.map(task=>[
          controlButton('open','№ ' + task.id,task.id),escape(task.fields.product),escape(task.fields.mtp || '—'),
          escape(task.fields.operation || '—'),escape(task.assignee_name),day(task.due),outcome(controlStatus(task)),
          escape(task.act?.number || '—')
        ])), canControl('planner','engineer','head') ? controlButton('new','Создать задание','',true) : '') +
    (selected ? taskDetail(selected) : '');
}

function taskDetail(task) {
  const actor = controlData.user;
  const ownsTask = actor && task.assignee===actor.id;
  const {card,act,fields} = task;
  const values = '<dl class="task-fields">' +
    Object.entries(fields).filter(([,value])=>value).map(([key,value])=>'<div><dt>' + taskFields[key] +
      '</dt><dd>' + escape(value) + '</dd></div>').join('') + '</dl>';
  const download = (kind,label)=>'<a class="button secondary" href="/api/workflow/' + task.id + '/' + kind +
    '.xlsx">' + icon('download') + label + '</a>';
  const cardBlock = card ? '<div class="card-result"><span>Карта <b>ОК-КРК-' + task.id + '</b></span><span>Дата ' +
    day(card.date) + '</span><span>Проверено <b>' + fmt(card.checked) + '</b></span><span>НП <b>' + fmt(card.np) +
    '</b></span><span>' + escape(task.inspector) + '</span></div>' +
    (card.defects.length ? '<p class="card-note">Дефекты: ' + escape(card.defects.join(', ')) + '</p>' : '') +
    (card.causes.length ? '<p class="card-note">Причины: ' + escape(card.causes.join(', ')) + '</p>' : '') +
    (card.description ? '<p class="card-note">' + escape(card.description) + '</p>' : '') +
    reportTable(measurementFields.map(([,label])=>label),
      card.measurements.map(line=>measurementFields.map(([key])=>escape(line[key] || '—')))) +
    (card.notes ? '<p class="card-note">' + escape(card.notes) + '</p>' : '') : empty('Ожидает оформления контролёром');
  const pdf = (kind,label)=>'<button type="button" class="button secondary" data-print="' + kind +
    '" data-task="' + task.id + '">' + icon('download') + label + '</button>';
  const controls = card ? '<div class="actions">' + pdf('card','Карта PDF') + download('card','Карта Excel') + '</div>' :
    ownsTask || canControl() ? controlButton('card','Оформить карту',task.id,true) : '';
  let actCard = '';
  if (card?.np && !act) {
    actCard = reportCard('Акт операционного контроля','По карте выявлено несоответствие',
      empty('Акт по карте ещё не оформлен'),ownsTask || canControl('engineer','head') ?
        controlButton('act','Оформить акт ОК',task.id,true) : '');
  } else if (act) {
    const isOpen = act.status==='open';
    let actions = pdf('act','Акт PDF') + download('act','Акт Excel');
    if (isOpen && canControl('engineer','head')) actions += controlButton('measure','Назначить меру',task.id);
    if (isOpen && (ownsTask || canControl('engineer','head'))) actions += controlButton('recheck','Повторный контроль',task.id);
    if (isOpen && canControl('head')) actions += controlButton('approve','Утвердить акт',task.id,true);
    const measures = reportTable(['Вид','Код дефекта','Причина','Мера','Исполнитель','Срок','Результат','Действие'],
      act.measures.map(measure=>[
        measure.kind==='design'?'Конструкторская':'Технологическая',escape(measure.defect || '—'),
        escape(measure.cause || '—'),escape(measure.description),escape(measure.name),day(measure.due),
        escape(measure.result || '—'),isOpen && !measure.completed && (actor?.id===measure.owner || canControl('head')) ?
          controlButton('measure-result','Внести результат',task.id+'-'+measure.id) : escape(measure.completed ? day(measure.completed) : '—')
      ]));
    actCard = reportCard('Акт ОК № ' + escape(act.number),
      day(act.issued) + ' · ' + (act.status==='approved' ? 'Утверждён · ' + escape(act.decision) : 'В работе'),
      (act.recheck ? '<div class="card-note">Повторный контроль: ' + escape(act.recheck) + '</div>' : '') + measures,
      '<div class="actions">' + actions + '</div>');
  }
  return '<div id="task-detail" tabindex="-1">' + reportCard('Задание № ' + task.id,'Контролёр: ' + escape(task.assignee_name) +
    ' · Срок: ' + day(task.due) + ' · В партии: ' + fmt(task.quantity),values) +
    '<div id="task-card" tabindex="-1">' + reportCard('Карта результатов контроля','Результаты из задания ОТК',cardBlock,controls) +
    '</div>' + (actCard ? '<div id="task-act" tabindex="-1">' + actCard + '</div>' : '') + '</div>';
}

function createControlTask() {
  const fields = Object.entries(taskFields).map(([key,label])=>textField(label,key,
    {required:key==='product',type:key==='instructions'?'textarea':'text',limit:4000})).join('');
  auxiliaryDialog('Новое задание ОТК','<div class="form-grid">' +
    employeeSelect('Назначить контролёра','assignee',item=>item.role==='inspector') +
    textField('Срок','due',{type:'date',required:true}) +
    textField('Количество изделий в партии','quantity',{type:'number',required:true}) + fields + '</div>',
    async form=>{
      const values=Object.fromEntries(form);
      const result=await postJSON('workflow/task',{...values,assignee:Number(values.assignee),quantity:Number(values.quantity)});
      controlId=result.id;
    });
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
    '<div class="form-grid">' + textField('Дата контроля','date',{type:'date',required:true,value:today}) +
    textField('Проверено, шт.','checked',{type:'number',required:true,value:task.quantity}) +
    textField('Количество НП, шт.','np',{type:'number',required:true,value:0}) +
    textField('Коды дефектов через запятую','defects') + textField('Коды причин через запятую','causes') +
    textField('Описание несоответствия','description',{type:'textarea',limit:16000}) +
    textField('Примечание','notes',{type:'textarea',limit:3000}) + '</div><div id="measurement-lines">' +
    controlMeasurement(0,task.fields.operation_no) + '</div><button type="button" class="button secondary" id="more-measurements">Добавить параметр</button>',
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
    target.scrollIntoView({block:'start'});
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
  if (action==='new') { createControlTask(); return; }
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
    '<p>Задание № ' + task.id + ' · Несоответствующая продукция: ' + fmt(task.card.np) + ' шт.</p>');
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
