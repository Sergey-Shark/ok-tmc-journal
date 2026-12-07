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
  ['last','Последняя деталь'],['last_value','Последнее значение'],['note','Примечание']
];
let controlData = {tasks:[],employees:[],user:null};
let controlView = 'all';
let controlId = null;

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
  const people = controlData.user;
  const visible = controlData.tasks.filter(task=>controlView==='all' || (people &&
    (task.assignee===people.id || task.act?.measures.some(measure=>measure.owner===people.id && !measure.completed))));
  const selected = controlData.tasks.find(task=>task.id===controlId);
  const worktabs = [
    ['all','Все задания'],
    ['mine','Мои задания и меры']
  ].map(([mode,label])=>controlButton(mode,label,'',mode===controlView)).join('');
  return '<div class="report-switch">' + worktabs + '</div>' +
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
  const controls = card ? download('card','Карта Excel') :
    ownsTask || canControl() ? controlButton('card','Оформить карту',task.id,true) : '';
  let actCard = '';
  if (card?.np && !act) {
    actCard = reportCard('Акт операционного контроля','По карте выявлено несоответствие',
      empty('Акт по карте ещё не оформлен'),ownsTask || canControl('engineer','head') ?
        controlButton('act','Оформить акт ОК',task.id,true) : '');
  } else if (act) {
    const isOpen = act.status==='open';
    let actions = download('act','Акт Excel');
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
  return '<div id="task-detail">' + reportCard('Задание № ' + task.id,'Контролёр: ' + escape(task.assignee_name) +
    ' · Срок: ' + day(task.due) + ' · В партии: ' + fmt(task.quantity),values) +
    reportCard('Карта результатов контроля','Результаты из задания ОТК',cardBlock,controls) + actCard + '</div>';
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
    measurementFields.map(([key,label])=>textField(label,key+'-'+index,{required:key==='parameter',
      value:key==='operation_no' ? operation : '',limit:1000})).join('') + '</div></fieldset>';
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

function handleControl(action, id) {
  if (action==='all' || action==='mine') { controlView=action; controlId=null; render(); return; }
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
