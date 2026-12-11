'use strict';

let inspectorSelection = null;
let inspectorFilter = 'all';
let inspectorDeskOwner = '';
let inspectorUnprinted = true;
const inspectorSelectedLabels = new Set();
const inspectorTimestamp = new Intl.DateTimeFormat('ru-RU',{
  timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'
});
const inspectorClock = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});

function inspectorDateTime(value,short=false) {
  const iso = value.replace(' ','T')+'Z';
  const date = new Date(iso);
  const sameDay = inspectorTimestamp.format(date).startsWith(day(controlData.today));
  const display = (short && sameDay ? inspectorClock : inspectorTimestamp).format(date).replace(', ',' · ');
  return '<time datetime="'+escape(iso)+'">'+escape(display)+'</time>';
}

function inspectorLatestCard(task,tasks,today) {
  if (!task) return null;
  const profile = operationProfile(task.fields);
  if (!(profile.designation || profile.product) || !(profile.operation || profile.opNo)) return null;
  return tasks.filter(candidate=>candidate.id!==task.id && candidate.card?.date && candidate.card.date<=today &&
    matchesOperation(profile,candidate.fields))
    .sort((a,b)=>b.card.date.localeCompare(a.card.date) || b.id-a.id)[0] || null;
}

function inspectorTaskCard(task) {
  const personal = !canControl('head');
  if (!task) return reportCard('Текущее задание','',empty(personal ?
    'Нет задания в работе. Откройте задание из очереди и нажмите «Начать контроль».' :
    'В выбранном списке нет открытых заданий на контроль'));
  const {fields} = task;
  const deadline = queueDeadline(task.due);
  const [label,tone] = deadlineTypes[deadline];
  const request = ['Заявка и участок',[task.request_id && '№ '+task.request_id,fields.area].filter(Boolean).join(' · ')];
  const quantity = ['Объём контроля',fmt(task.check_quantity)+' из '+fmt(task.quantity)+' шт.'];
  const batch = ['Партия или серия',fields.lot || fields.serial];
  const facts = personal ? [
    request,quantity,['Производственная операция',controlOperation(fields)],
    ['№ контрольной операции',fields.control_no],['НД на контроль',fields.standard],['Что проверить',fields.instructions]
  ] : [request,batch,['Операция',controlOperation(fields)],quantity];
  if (personal && batch[1]) facts.push(batch);
  const status = (personal ? '<span class="inspector-started"><span class="queue-deadline mint">В работе</span> С '+
    inspectorDateTime(task.started_at,true)+'</span>' : '')+
    '<span class="queue-deadline '+tone+'">'+label+(task.due?' · '+day(task.due):'')+'</span>';
  const taskLabel = personal ? '<a class="queue-kind lilac" href="#workflow/'+task.id+'">Задание ОТК № '+task.id+'</a>' :
    '<span class="queue-kind lilac">Задание ОТК № '+task.id+' · '+escape(task.assignee_name)+'</span>';
  const claim = '<div class="inspector-task-head">'+(personal?'':taskLabel)+status+'</div>';
  const brief = personal ? '' : '<dl class="inspector-facts scope">'+[
    ['Что проверить',fields.instructions],['Требования',fields.standard]
  ].map(([key,value])=>'<div><dt>'+key+'</dt><dd>'+escape(value || 'Не указано в задании')+'</dd></div>').join('')+'</dl>';
  return '<section class="card chart-card inspector-task-card">'+claim+'<h2>'+escape(fields.product)+'</h2>'+
    (personal?'<div class="inspector-task-no">'+taskLabel+'</div>':'')+
    '<dl class="inspector-facts">'+facts.map(([key,value])=>'<div><dt>'+key+'</dt><dd>'+escape(value || '—')+'</dd></div>').join('')+
    '</dl>'+brief+'<div class="actions">'+controlButton('card','Внести результат',task.id,true)+
    (personal?'':'<a class="button secondary" href="#workflow/'+task.id+'">Открыть задание</a>'+
      (task.request_id?'<a class="button secondary" href="#requests/'+task.request_id+'">Заявка № '+task.request_id+'</a>':''))+
    '</div></section>';
}

function inspectorParameters(task,previous) {
  if (!task) return reportCard('Параметры проверки','',empty('Здесь будут параметры выбранного задания'));
  const content = previous?.card.measurements.length ?
    reportTable(['Параметр из предыдущей карты','Средство измерений','Последний записанный замер'],previous.card.measurements.map(line=>[
      escape(line.parameter || '—'),escape(line.tool || '—'),escape(line.last_value || line.middle_value || line.first_value || '—')
    ])) : empty('По этой детали и операции предыдущих карт с замерами нет');
  const source = previous ? '<a class="text-button" href="#controlResults/'+previous.id+'">ОК-КРК-'+previous.id+' ›</a>' : '';
  return reportCard('Параметры текущей проверки',previous ? 'Замеры по совпадающей детали и операции · '+day(previous.card.date) :
    'Результаты этой проверки появятся после оформления карты',content+
      '<details class="inspector-history" open><summary>Предыдущие несоответствия по детали и операции</summary>'+
      operationRisk(task.fields,task.entry)+'</details>',source);
}

function inspectorInstruments(previous) {
  const tools = [...new Set((previous?.card.measurements || []).map(line=>String(line.tool || '').trim()).filter(Boolean))];
  return reportCard('Средства измерений','Инструменты из предыдущей карты по этой операции',
    tools.length ? '<ul class="inspector-instruments">'+tools.map(tool=>'<li>'+escape(tool)+'</li>').join('')+'</ul>' :
      empty('В предыдущих картах средства измерений не указаны'));
}

function inspectorQueue(inspections,followups,task) {
  const filters = [['all','Все'],['today','Сегодня'],['late','Просрочено']];
  const tabs = '<div class="inspector-switch" aria-label="Фильтр заданий">'+filters.map(([key,label])=>
    '<button type="button" class="button '+(inspectorFilter===key?'primary':'secondary')+'" data-inspector-filter="'+key+
    '" aria-pressed="'+(inspectorFilter===key)+'">'+label+'</button>').join('')+'</div>';
  const selected = inspections.filter(item=>inspectorFilter==='all' || queueDeadline(item.due)===inspectorFilter);
  const items = selected.map(({task:item,due})=>{
    const [label,tone] = deadlineTypes[queueDeadline(due)];
    const description = ['№ '+item.id,item.fields.area,controlOperation(item.fields),item.fields.lot,
      canControl('head') && item.assignee_name].filter(Boolean).join(' · ');
    return '<button class="inspector-queue-row" type="button" data-inspector-task="'+item.id+'" aria-pressed="'+
      (item===task)+'"><span class="badge blue">ОК</span><span><strong>'+escape(item.fields.product)+'</strong><small>'+
      escape(description)+'</small></span><span class="inspector-queue-qty"><b>'+fmt(item.check_quantity)+' шт.</b>'+
      '<span class="queue-deadline '+tone+'">'+label+(due?' · '+day(due):'')+'</span></span></button>';
  });
  const related = followups.length ? '<details class="inspector-history"><summary>Другие поручения · '+fmt(followups.length)+
    '</summary>'+employeeQueueTable(followups)+'</details>' : '';
  return reportCard((canControl('head')?'Задания ОТК':'Мои задания ОТК')+' · '+fmt(selected.length),'Выберите задание для проверки',
    (items.length ? '<div class="inspector-queue">'+items.join('')+'</div>' : empty('По выбранным срокам заданий нет'))+related,tabs);
}

function inspectorWaitingQueue(inspections,current) {
  const waiting = inspections.filter(({task})=>task!==current)
    .sort((a,b)=>a.task.created.localeCompare(b.task.created) || a.task.id-b.task.id);
  const items = waiting.map(({task,due},index)=>{
    const [label,tone] = deadlineTypes[queueDeadline(due)];
    const description = ['№ '+task.id,controlOperation(task.fields),fmt(task.check_quantity)+' из '+fmt(task.quantity)+' шт.'];
    return '<li class="inspector-waiting-row"><span class="inspector-position">'+(index+1)+'</span><span class="inspector-waiting-info">'+
      '<strong>'+escape(task.fields.product)+'</strong><small>'+escape(description.filter(Boolean).join(' · '))+'</small></span>'+
      '<span class="inspector-created"><small>Создано</small>'+inspectorDateTime(task.created)+'</span>'+
      '<span class="queue-deadline '+tone+'">'+label+(due?' · '+day(due):'')+'</span>'+
      '<a class="button secondary" href="#workflow/'+task.id+'" aria-label="Открыть задание № '+task.id+'">Открыть</a></li>';
  });
  return reportCard('Очередь заданий ОТК <span class="inspector-queue-count">'+fmt(waiting.length)+'</span>','',
    items.length ? '<ol class="inspector-queue inspector-waiting-list">'+items.join('')+'</ol>' : empty('В очереди нет заданий'),
    '<small class="inspector-heading-meta">По дате и времени создания ↑</small>');
}

function canPrintDepartmentLabels() {
  return canControl('engineer','head');
}

function inspectorScope(id) {
  if (!canPrintDepartmentLabels()) return id===controlData.user.id;
  return !inspectorDeskOwner || String(id)===inspectorDeskOwner;
}

function inspectorCards() {
  const {tasks,today} = controlData;
  return tasks.filter(task=>task.card?.date && task.card.date<=today && inspectorScope(task.inspector_id));
}

function inspectorLabelCards() {
  return inspectorCards().filter(task=>!inspectorUnprinted || !task.label_printed_at)
    .sort((a,b)=>b.card.date.localeCompare(a.card.date) || b.id-a.id);
}

function inspectorLabels(ownerSelector='',compact=false) {
  const cards = inspectorLabelCards();
  const ids = new Set(cards.map(task=>task.id));
  for (const id of inspectorSelectedLabels) if (!ids.has(id)) inspectorSelectedLabels.delete(id);
  const selected = inspectorSelectedLabels.size;
  const allSelected = cards.length && selected===cards.length;
  const grouped = [...groupBy(cards,task=>task.card.date)];
  const groups = grouped.map(([date,tasks])=>'<section class="inspector-label-group">'+
    '<button type="button" class="text-button" data-label-day="'+escape(date)+'" aria-pressed="'+
    tasks.every(task=>inspectorSelectedLabels.has(task.id))+'">'+day(date)+' · '+fmt(tasks.length)+' ярл.</button>'+
    '<div class="inspector-label-grid">'+tasks.map(task=>{
      const {card,fields} = task;
      const title = card.np ? 'НЕ БРАТЬ' : 'СООТВЕТСТВУЕТ';
    const printStatus = (card.np?'НП '+fmt(card.np)+' шт. · ':'')+(task.label_printed_at?'Печать отмечена':'Без отметки о печати');
    return '<div class="inspector-label-item"><button type="button" class="inspector-label '+(card.np?'hold':'good')+
        '" title="'+escape(printStatus)+
        '" aria-pressed="'+inspectorSelectedLabels.has(task.id)+'" data-inspector-label="'+task.id+'"><small>ОК-КРК-'+task.id+
        '</small><strong>'+title+'</strong><span>'+escape(fields.drawing || fields.product)+'</span>'+
        (canPrintDepartmentLabels()?'<small>'+escape(task.inspector)+'</small>':'')+
        (compact?'':'<small>'+printStatus+'</small>')+'</button>'+
        (!compact || inspectorSelectedLabels.has(task.id)?resultLink(task.id):'')+'</div>';
    }).join('')+'</div></section>');
  const tools = '<div class="inspector-label-controls"><button type="button" class="button secondary" data-label-unprinted aria-pressed="'+
    inspectorUnprinted+'">Только ненапечатанные</button><button type="button" class="button secondary" data-label-all'+
    (cards.length?'':' disabled')+'>'+(allSelected?'Снять все отметки':'Отметить все')+'</button><span>Выбрано '+fmt(selected)+'</span></div>';
  const actions = '<div class="inspector-label-controls"><button type="button" class="button primary" data-label-action="print"'+
    (selected?'':' disabled')+'>'+icon('print')+'Печать ярлыков</button><button type="button" class="button secondary" data-label-action="printed"'+
    (selected?'':' disabled')+'>Отметить напечатанными</button></div>';
  const results = groups.length?'<div class="inspector-results">'+groups.join('')+'</div>':empty('В выбранном списке ярлыков нет');
  if (compact) {
    return reportCard('Печать ярлыков','',results+'<details class="inspector-print-options"'+(selected?' open':'')+
      '><summary>Параметры печати</summary>'+tools+actions+'</details>',
      '<small class="inspector-heading-meta">100 × 70 мм</small>');
  }
  return reportCard('Печать ярлыков','100 × 70 мм · '+(canPrintDepartmentLabels()?'по картам отдела':'по оформленным вами картам'),ownerSelector+tools+actions+results);
}

async function actOnInspectorLabels(button,action) {
  const tasks = inspectorLabelCards().map(task=>task.id).filter(id=>inspectorSelectedLabels.has(id));
  if (!tasks.length) return;
  const buttons = [...document.querySelectorAll('[data-label-action]')];
  for (const control of buttons) control.disabled = true;
  try {
    if (action==='print') {
      await printControlLabels(tasks);
    } else {
      await postJSON('workflow/labels/printed',{tasks});
      for (const id of tasks) inspectorSelectedLabels.delete(id);
      await refreshControl();
      render();
      notify('Ярлыки отмечены как напечатанные');
    }
  } catch (issue) {
    notify(issue.message,true);
  } finally {
    for (const control of buttons) control.disabled = false;
    if (button.isConnected) button.focus({preventScroll:true});
  }
}

function inspectorDay(cards,inspections,today) {
  const completed = cards.filter(task=>task.card.date===today);
  const totals = [
    ['Карт оформлено',completed.length],['Проверено по картам, шт.',completed.reduce((sum,task)=>sum+task.card.checked,0)],
    ['С несоответствием, шт.',completed.reduce((sum,task)=>sum+task.card.np,0)],
    ['Просроченных заданий',inspections.filter(item=>queueDeadline(item.due)==='late').length]
  ];
  return reportCard(canControl('head')?'Итоги дня':'Мой день',day(today),'<dl class="desk-totals">'+totals.map(([key,value])=>
    '<div><dt>'+key+'</dt><dd>'+fmt(value)+'</dd></div>').join('')+'</dl>');
}

function inspectorWeek(cards,today) {
  const date = new Date(today+'T00:00:00Z');
  const monday = date.getUTCDate()-(date.getUTCDay()+6)%7;
  const weekdays = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
  const cardsByDate = groupBy(cards,task=>task.card.date);
  const week = weekdays.map((label,index)=>{
    const key = new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),monday+index)).toISOString().slice(0,10);
    return {key,label,count:key>today?null:(cardsByDate.get(key)?.length || 0)};
  });
  const peak = Math.max(1,...week.map(item=>item.count || 0));
  return reportCard('Неделя · карты контроля','Оформлено по дням',
    '<div class="inspector-week">'+week.map(({key,label,count})=>'<div'+(key===today?' class="today"':'')+
      ' title="'+day(key)+'"><b>'+(count===null?'—':fmt(count))+'</b>'+
      '<i style="height:'+((count || 0)/peak*78+2)+'px"></i><small>'+label+'</small></div>').join('')+'</div>');
}

function inspectorOwnerSelector(tasks,label='Сотрудник') {
  const participants = new Set(tasks.flatMap(task=>[task.assignee,task.inspector_id]));
  const options = controlData.employees.filter(person=>person.role==='inspector' || participants.has(person.id));
  return '<label class="inspector-owner">'+label+'<select id="inspector-owner"><option value="">Весь отдел</option>'+
    options.map(person=>'<option value="'+person.id+'"'+(String(person.id)===inspectorDeskOwner?' selected':'')+'>'+
      escape(person.name)+'</option>').join('')+'</select></label>';
}

function inspectorDeskDetails(task,previous,cards,today,followups) {
  const operation = task?.fields.operation_no;
  const caption = previous?.card.measurements.length ? 'Есть замеры из предыдущей карты.' : task ?
    'По детали'+(operation?' и операции № '+escape(operation):'')+' предыдущих карт с замерами нет.' :
    'Параметры появятся после начала контроля.';
  const checks = task ? inspectorParameters(task,previous)+inspectorInstruments(previous) : '';
  const related = followups.length ? reportCard('Другие поручения','',employeeQueueTable(followups)) : '';
  return reportCard('Параметры, средства измерений и история',caption,
    '<details class="inspector-desk-details"><summary>Подробнее</summary>'+checks+related+inspectorWeek(cards,today)+
    '<button type="button" class="button secondary" data-work-refresh>Обновить</button></details>');
}

function inspectorDesk() {
  const {tasks,today} = controlData;
  const supervisor = canControl('head');
  const queue = employeeQueue();
  const inspections = supervisor ? tasks.filter(task=>!task.card && inspectorScope(task.assignee))
    .map(task=>({task,due:task.due})).sort((a,b)=>(a.due || '9999').localeCompare(b.due || '9999') || b.task.id-a.task.id) :
    queue.filter(item=>item.kind==='inspect');
  const followups = supervisor ? [] : queue.filter(item=>item.kind!=='inspect');
  const cards = inspectorCards();
  const current = supervisor ? inspections.find(({task})=>task.id===inspectorSelection)?.task || inspections[0]?.task :
    inspections.find(({task})=>task.started_at)?.task;
  const previous = inspectorLatestCard(current,tasks,today);
  if (!supervisor) {
    return '<div class="inspector-desk-grid inspector-desk-current">'+
      '<div class="inspector-stack">'+inspectorTaskCard(current)+inspectorWaitingQueue(inspections,current)+
      inspectorDeskDetails(current,previous,cards,today,followups)+'</div>'+
      '<div class="inspector-stack">'+inspectorDay(cards,inspections,today)+inspectorLabels('',true)+'</div></div>';
  }
  return deskHeader(false)+(supervisor?inspectorOwnerSelector(tasks):'')+'<div class="inspector-desk-grid">'+
    '<div class="inspector-main">'+inspectorTaskCard(current)+'</div><div class="inspector-day">'+inspectorDay(cards,inspections,today)+'</div>'+
    '<div class="inspector-parameters">'+inspectorParameters(current,previous)+'</div><div class="inspector-equipment">'+inspectorInstruments(previous)+'</div>'+
    '<div class="inspector-active">'+inspectorQueue(inspections,followups,current)+'</div><div class="inspector-recent">'+inspectorLabels()+'</div>'+
    '<div class="inspector-history-week">'+inspectorWeek(cards,today)+'</div></div>';
}

function handleInspectorDeskClick(button) {
  const action = button.dataset.control;
  if (action==='start' || action==='return-to-queue') {
    button.disabled = true;
    postJSON('workflow/'+button.dataset.id+'/'+action,{}).then(async ()=>{
      await refreshControl();
      if (location.hash!=='#desk') location.hash = 'desk';
      else render();
    }).catch(issue=>notify(issue.message,true)).finally(()=>{button.disabled = false;});
    return true;
  }
  const {inspectorFilter:filter,inspectorTask:task,inspectorLabel:label,labelDay,labelAction} = button.dataset;
  if (labelAction) {
    actOnInspectorLabels(button,labelAction);
    return true;
  }
  const unprinted = button.hasAttribute('data-label-unprinted');
  const all = button.hasAttribute('data-label-all');
  if (!filter && !task && !unprinted && !all && !label && !labelDay) return false;
  if (filter) inspectorFilter = filter;
  if (task) inspectorSelection = Number(task);
  if (unprinted) inspectorUnprinted = !inspectorUnprinted;
  if (all || labelDay || label) {
    const ids = label ? [Number(label)] : inspectorLabelCards().filter(task=>!labelDay || task.card.date===labelDay).map(task=>task.id);
    const remove = ids.every(id=>inspectorSelectedLabels.has(id));
    for (const id of ids) {
      if (remove) inspectorSelectedLabels.delete(id);
      else inspectorSelectedLabels.add(id);
    }
  }
  const results = button.closest('.inspector-results');
  const scroll = results?.scrollTop || 0;
  render();
  if (results && $('.inspector-results')) $('.inspector-results').scrollTop = scroll;
  const attribute = ['data-inspector-filter','data-inspector-task','data-label-unprinted','data-label-all',
    'data-inspector-label','data-label-day'].find(name=>button.hasAttribute(name));
  [...document.querySelectorAll('['+attribute+']')].find(item=>
    item.getAttribute(attribute)===button.getAttribute(attribute))?.focus({preventScroll:true});
  return true;
}
