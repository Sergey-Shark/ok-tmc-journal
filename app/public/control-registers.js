'use strict';

const controlRegistryFilters = new Map();

function controlSummary(title, entries) {
  const scale = Math.max(1,...entries.map(([,value])=>value));
  return '<article class="card control-summary"><h3>'+escape(title)+'</h3>'+
    (entries.length ? entries.map(([label,value,filter,shown])=>{
      const content = '<span>'+escape(label)+'</span><span class="control-meter" aria-hidden="true"><i style="width:'+
        Math.round(100*value/scale)+'%"></i></span><b>'+escape(shown ?? fmt(value))+'</b>';
      return filter ? '<button type="button" class="control-summary-line" data-control-quick="'+escape(JSON.stringify(filter))+'">'+content+'</button>' :
        '<div class="control-summary-line">'+content+'</div>';
    }).join('') : '<p>Нет записей</p>')+'</article>';
}

function controlCounts(records, read, key, limit=6) {
  return [...groupBy(records,read)].sort((a,b)=>b[1].length-a[1].length).slice(0,limit)
    .map(([label,entries])=>[label || 'Не указано',entries.length,key?[key,label]:null]);
}

function controlDaily(records,date,limit=6) {
  return [...groupBy(records.filter(record=>date(record)),date)].sort((a,b)=>b[0].localeCompare(a[0]))
    .slice(0,limit).reverse().map(([value,items])=>[day(value),items.length,['date',value]]);
}

function controlRegistry(name, cards, columns, records, action='') {
  const state = controlRegistryFilters.get(name) || {query:'',filters:new Map()};
  controlRegistryFilters.set(name,state);
  const fields = columns.filter(column=>column.key);
  const filtered = records.filter(record=>
    normalize(record.search).includes(normalize(state.query)) &&
    [...state.filters].every(([key,value])=>String(record[key] ?? '')===value));
  const options = column=>{
    const values = [...new Set(records.map(record=>String(record[column.key] ?? '')))].filter(Boolean);
    const selection = state.filters.get(column.key);
    if (selection && !values.includes(selection)) values.push(selection);
    return '<select aria-label="'+escape(column.title)+'" data-control-filter="'+column.key+'">'+
      '<option value="">Все</option>'+values.sort((a,b)=>a.localeCompare(b,'ru',{numeric:true}))
        .map(value=>'<option value="'+escape(value)+'"'+(selection===value?' selected':'')+'>'+
          escape(column.format ? column.format(value) : value)+'</option>').join('')+'</select>';
  };
  return '<section class="control-registry" data-control-registry="'+name+'">'+
    '<div class="control-summaries">'+cards.join('')+'</div>'+
    '<div class="card control-toolbar"><label>Поиск <input type="search" data-control-query value="'+escape(state.query)+
    '" placeholder="Номер, продукция, партия, сотрудник"></label><span aria-live="polite">Найдено · '+fmt(filtered.length)+
    '</span><div class="actions">'+((state.query || state.filters.size)?'<button type="button" class="button secondary" data-control-reset>Сбросить фильтры</button>':'')+ action+'</div></div>'+
    '<div class="table-scroll control-table"><table><thead><tr>'+columns.map(column=>'<th scope="col">'+escape(column.title)+'</th>').join('')+
    '</tr>'+(fields.length?'<tr class="control-column-filters">'+columns.map(column=>'<td>'+(column.key?options(column):'')+'</td>').join('')+'</tr>':'')+
    '</thead><tbody>'+ (filtered.length ? filtered.map(record=>'<tr>'+record.cells.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('') :
      '<tr><td colspan="'+columns.length+'">'+empty()+'</td></tr>')+'</tbody></table></div></section>';
}

function changeControlRegistry(input, update) {
  const name = input.closest('[data-control-registry]')?.dataset.controlRegistry;
  if (!name) return;
  const position = input.type==='search' ? [input.selectionStart,input.selectionEnd] : null;
  update(controlRegistryFilters.get(name));
  const selector = input.hasAttribute('data-control-query') ? '[data-control-query]' :
    input.dataset.controlFilter ? '[data-control-filter="'+input.dataset.controlFilter+'"]' :
    input.dataset.controlQuick ? '[data-control-quick]' : '[data-control-query]';
  const quick = input.dataset.controlQuick;
  render();
  const next = quick ? [...document.querySelectorAll(selector)].find(item=>item.dataset.controlQuick===quick) : $(selector);
  next?.focus({preventScroll:true});
  if (position!==null) next?.setSelectionRange(...position);
}

function handleControlRegistryClick(button) {
  if (button.dataset.controlQuick) {
    const [key,value] = JSON.parse(button.dataset.controlQuick);
    changeControlRegistry(button,state=>{
      const selected = String(value);
      if (state.filters.get(key)===selected) state.filters.delete(key);
      else state.filters.set(key,selected);
    });
    return true;
  }
  if (!button.hasAttribute('data-control-reset')) return false;
  changeControlRegistry(button,state=>{ state.query=''; state.filters.clear(); });
  return true;
}

document.querySelector('#main').addEventListener('input',event=>{
  if (event.target.hasAttribute('data-control-query')) {
    changeControlRegistry(event.target,state=>{state.query=event.target.value;});
  }
});
document.querySelector('#main').addEventListener('change',event=>{
  const {controlFilter:key} = event.target.dataset;
  if (key) changeControlRegistry(event.target,state=>{
    if (event.target.value) state.filters.set(key,event.target.value);
    else state.filters.delete(key);
  });
});

const registryColumn = (title,key,format)=>({title,key,format});
const controlLink = (route,label)=>'<a class="text-button" href="#'+route+'">'+escape(label)+'</a>';
const controlSub = text=>text ? '<small class="control-sub">'+escape(text)+'</small>' : '';
const requestLink = id=>id ? controlLink('requests/'+id,'Заявка № '+id) : '—';
const taskLink = id=>controlLink('workflow/'+id,'№ '+id);
const resultLink = id=>controlLink('controlResults/'+id,'ОК-КРК-'+id);
const actLink = task=>task.act ? controlLink('controlActs/'+task.id,task.act.number) : '—';
const controlOperation = fields=>[fields.operation_no,fields.operation].filter(Boolean).join(' · ') || '—';

function requestNext(item) {
  const applicant = isShopMaster() || isSupplyViewer();
  if (isSupplyViewer() && ['draft','returned'].includes(item.stage)) return 'Только просмотр';
  if (controlData.user?.role==='engineer' && item.state==='accepted' && item.unassigned_count>0) return 'Назначить контролёра';
  return {
    draft:'Подать заявку',submitted:applicant?'Дождаться рассмотрения ОТК':'Рассмотреть в ОТК',returned:'Уточнить заявку',
    assigning:applicant?'Дождаться назначения задания':'Назначить контролёра',in_progress:'Ожидать результата задания',
    awaiting_decision:'Отследить решение по акту',closed:'Готово'
  }[item.stage];
}

function controlRequestRegistry(requests,personal=false) {
  const tasksByRequest = groupBy(controlData.tasks,task=>task.request_id);
  const records = requests.map(item=>{
    const tasks = tasksByRequest.get(item.id) || [];
    const acts = tasks.filter(task=>task.act);
    const areas = [...new Set(item.items.map(position=>position.fields.area).filter(Boolean))].join(' · ') || '—';
    const product = item.items.map(position=>position.fields.product).join(' · ');
    const date = item.created.slice(0,10);
    const stage = requestStages[item.stage][0];
    const next = requestNext(item);
    const route = [['Позиции',item.items.length],['Задания',item.task_count],
      ['Карты',item.card_count+' / '+item.task_count],['Акты',acts.filter(task=>task.act.status==='approved').length+' / '+acts.length]];
    return {
      area:areas,stage,date,next,search:[item.id,product,areas,item.author,...item.items.map(position=>position.fields.lot)].join(' '),
      cells:[requestLink(item.id)+controlSub(day(date)),escape(areas),escape(product),
        '<div class="control-route">'+route.map(([title,value])=>'<span>'+title+'<b>'+value+'</b></span>').join('')+'</div>',
        escape(next),...(personal?[]:[escape(item.author)]),day(item.due),requestBadge(item.stage)]
    };
  });
  const defects = requests.filter(item=>(tasksByRequest.get(item.id) || []).some(task=>task.card?.np));
  return controlRegistry(personal?'my-requests':'requests',[
    ...(personal && isShopMaster() ? ['<div class="master-create-request">'+
      requestButton('new',icon('plus')+'<span>Создать заявку</span>','',true)+'</div>'] : []),
    controlSummary('Сейчас в работе',controlCounts(records.filter(record=>record.next!=='Готово'),record=>record.stage,'stage')),
    controlSummary('Заявки с несоответствием',[[fmt(defects.length)+' из '+fmt(requests.length)+' заявок',defects.length]]),
    controlSummary('Участки',controlCounts(records,record=>record.area,'area')),
    controlSummary('Заявки по дням',controlDaily(records,record=>record.date))
  ],[registryColumn('Заявка','date',day),registryColumn('Участок','area'),registryColumn('Продукция'),registryColumn('Маршрут'),
    registryColumn('Следующий шаг','next'),...(personal?[]:[registryColumn('Заявитель')]),registryColumn('Срок'),registryColumn('Статус','stage')],
    records,personal ? '<button type="button" class="button secondary" data-work-refresh>Обновить</button>' :
      (isShopMaster() || canControl()) ? requestButton('new','Создать заявку','',true) : '');
}

function controlTaskRegistry(tasks) {
  const records = tasks.map(task=>{
    const operation = controlOperation(task.fields);
    const stage = controlStatus(task);
    const next = task.repeat && task.card ? task.repeat.number : task.card ? (task.card.np ? task.act ? (task.act.status==='approved'?'Готово':'Акт в работе') : 'Оформить акт ОК' : 'Готово')
      : 'Оформить карту контроля';
    return {operation,stage,next,owner:task.assignee_name,date:task.created.slice(0,10),
      search:[task.id,task.request_id,task.fields.product,task.fields.lot,task.assignee_name,task.fields.area].join(' '),
      cells:[taskLink(task.id)+controlSub(day(task.created.slice(0,10))),escape(operation),
        escape(task.fields.area || '—')+controlSub(task.fields.lot)+requestLink(task.request_id),escape(task.fields.product),
        controlProgress(task),escape(next),escape(task.assignee_name),day(task.due),outcome(stage)]
    };
  });
  return controlRegistry('workflow',[
    controlSummary('Задания в работе',controlCounts(records.filter(record=>record.next!=='Готово'),record=>record.stage,'stage')),
    controlSummary('Задания с несоответствиями',[[fmt(tasks.filter(task=>task.card?.np).length)+' из '+fmt(tasks.filter(task=>task.card).length)+' завершённых проверок',tasks.filter(task=>task.card?.np).length]]),
    controlSummary('Исполнители',controlCounts(records,record=>record.owner,'owner')),
    controlSummary('Задания по дням',controlDaily(records,record=>record.date))
  ],[registryColumn('Задание','date',day),registryColumn('Операция','operation'),registryColumn('Участок · заявка'),
    registryColumn('Продукция'),registryColumn('Проверено / НП'),registryColumn('Следующий шаг','next'),
    registryColumn('Исполнитель','owner'),registryColumn('Срок'),registryColumn('Статус','stage')],records);
}

function controlProgress(task) {
  const checked = task.card?.checked || 0;
  return '<span class="control-meter" aria-hidden="true"><i style="width:'+Math.min(100,Math.round(100*checked/Math.max(1,task.check_quantity)))+
    '%"></i></span>'+controlSub(fmt(checked)+' / '+fmt(task.check_quantity)+' шт. · НП '+fmt(task.card?.np || 0));
}

function controlRegistryTask(view) {
  const id = Number(location.hash.split('/')[1]);
  return controlData.tasks.find(task=>task.id===id && (view==='act'?task.act:task.card));
}

function controlRelated(task,back) {
  return '<div class="report-switch">'+controlLink(back,'← К реестру')+(isSupplyViewer()?'':taskLink(task.id))+requestLink(task.request_id)+
    (back==='controlActs'?resultLink(task.id):task.act?actLink(task):'')+'</div>';
}

function controlResultsReport() {
  if (!data.shared || !controlData.user) return empty('Результаты контроля доступны в общей базе');
  const master = isSupplyViewer();
  const selected = controlRegistryTask('result');
  if (selected) return controlRelated(selected,'controlResults')+taskDetail(selected,'result')+
    (master?'':taskDetail(selected,'act'));
  if (master && location.hash.includes('/')) return reportCard('Результат недоступен','',
    empty('Карта не найдена среди результатов по вашим заявкам'),controlLink('controlResults','← К реестру'));
  const records = controlData.tasks.map(task=>{
    const {card,fields,act} = task;
    const date = card?.date || '';
    const operation = controlOperation(fields);
    const status = card ? card.np ? 'Не соответствует' : 'Соответствует' : 'Ожидает контроля';
    const actState = task.repeat ? task.repeat.number : act ? controlActStage(task).label : card?.np ? 'Требуется акт' : '';
    const code = actDefects(task);
    const owner = task.inspector || task.assignee_name;
    return {date,operation,status,owner,actState,code,search:[task.id,fields.product,fields.lot,task.request_id,owner].join(' '),
      cells:[date?day(date):'—',escape(operation),escape(fields.product)+controlSub(fields.lot),
        (card ? resultLink(task.id) : taskLink(task.id))+controlProgress(task),outcome(status),
        (master?'':taskLink(task.id)+' ')+requestLink(task.request_id),escape(owner),
        act ? actLink(task)+controlSub(actState) : task.repeat ? controlLink('controlActs/'+task.repeat.parent,actState) : escape(actState || '—')]
    };
  }).sort((a,b)=>b.date.localeCompare(a.date));
  const counts = controlCounts(records,record=>record.status,'status');
  const nonconforming = records.filter(record=>record.status==='Не соответствует').length;
  const completed = records.filter(record=>record.date).length;
  const codes = records.flatMap(record=>record.code);
  return controlRegistry('controlResults',[
    controlSummary('Результаты',counts),
    controlSummary('Результаты с несоответствиями',[[fmt(nonconforming)+' из '+fmt(completed)+' оформленных карт',nonconforming],
      ['НП без акта',records.filter(record=>record.actState==='Требуется акт').length,['actState','Требуется акт']]]),
    controlSummary('Частые несоответствия',controlCounts(codes,code=>code).map(([code,n])=>[[code,data['Код дефекта НП']?.[code]].filter(Boolean).join(' · '),n])),
    controlSummary('Результаты по дням',controlDaily(records,record=>record.date))
  ],[registryColumn('Дата контроля','date',day),registryColumn('Операция','operation'),registryColumn('Изделие · партия'),
    registryColumn('Карта и результаты'),registryColumn('Итог позиции','status'),registryColumn(master?'Заявка':'Задание · заявка'),
    registryColumn('Контролёр','owner'),registryColumn('Акт ОК','actState')],records);
}

function controlActStage(task) {
  const {act} = task;
  if (act.route) {
    const phase=actPhaseIndex(act.route);
    return {...act.route,phase,label:actPhases[phase][0],assigned:act.route.options.some(o=>o.target!=='amend')};
  }
  if (act.status==='approved') return {label:'Утверждён',index:5,owners:[]};
  const latest = act.history?.at(-1)?.action;
  if (latest==='Акт ОК передан на утверждение') {
    return {label:'На утверждении',index:4,owners:['Руководитель ОТК'],assigned:canControl('head')};
  }
  const active = act.measures.filter(measure=>!measure.completed);
  if (active.length) return {label:'Выполнение мер',index:2,owners:[...new Set(active.map(measure=>measure.name))],
    assigned:active.some(measure=>measure.owner===controlData.user.id)};
  if (act.recheck) return {label:'Повторный контроль внесён',index:3,owners:['Руководитель ОТК'],assigned:canControl('head')};
  if (act.measures.length) return {label:'Меры выполнены',index:3,owners:['Руководитель ОТК'],assigned:canControl('head')};
  if (latest==='Начато определение мер по акту ОК') {
    return {label:'Определение мер',index:1,owners:['Инженер ОТК'],assigned:canControl('engineer','head')};
  }
  return {label:'На согласовании в ОТК',index:0,owners:['Инженер / руководитель ОТК'],assigned:canControl('engineer','head')};
}

function controlActsReport() {
  if (!data.shared || !controlData.user) return empty('Акты ОК доступны в общей базе');
  const selected = controlRegistryTask('act');
  const master = isSupplyViewer();
  if (selected?.act.route) return taskDetail(selected,'act');
  if (selected) return controlRelated(selected,'controlActs')+
    reportCard('Несоответствующая продукция',escape(selected.fields.product),
      '<div class="card-result"><span>Операция <b>'+escape(controlOperation(selected.fields))+'</b></span>'+
      '<span>НП <b>'+fmt(selected.card.np)+' шт.</b></span><span>Этап <b>'+escape(controlActStage(selected).label)+'</b></span></div>'+
      (selected.card.description?'<p>'+escape(selected.card.description)+'</p>':'')+
      '<p>'+selected.card.defects.map(code=>escape([code,data['Код дефекта НП']?.[code]].filter(Boolean).join(' · '))).join(', ')+'</p>')+
    taskDetail(selected,'act');
  const records = controlData.tasks.filter(task=>task.act).map(task=>{
    const {act,fields} = task;
    const stage = controlActStage(task);
    const decision = act.decision || 'Ещё не принято';
    const owner = stage.owners.join(', ') || '—';
    const late = act.measures.some(measure=>!measure.completed && measure.due && measure.due<controlData.today);
    const due=act.route?.due;
    const stageLate=due && due<controlData.today;
    const since = act.route?.received || (act.route?.events.at(-1)?.at || act.history?.at(-1)?.at || act.issued).slice(0,10);
    return {stage:stage.label,area:fields.area || '—',decision,owner,late:late||stageLate?'Да':'Нет',mine:stage.assigned?'Да':'Нет',
      open:act.status!=='approved',search:[act.number,fields.product,fields.lot,fields.area,task.request_id,owner].join(' '),
      cells:[actLink(task)+controlSub(day(act.issued)), escape(act.route?.direction || 'ОК'),
        '<div class="control-act-track" aria-hidden="true">'+Array.from({length:act.route?actPhases.length:6},(_,i)=>'<i'+(i<=(stage.phase??stage.index)?' class="current"':'')+'></i>').join('')+'</div>'+
          escape(stage.label)+(stage.assigned?controlSub('Ждёт вас'):''),
        escape(fields.area || '—')+controlSub(fields.lot)+requestLink(task.request_id),
        escape(fields.product),fmt(task.card.np),outcome(decision),act.status==='approved'?'—':day(since)+(due?controlSub((stageLate?'Просрочено · ':'Срок ')+day(due)):'')+(late?controlSub('Срок меры истёк'):''),
        escape(owner)]
    };
  });
  return controlRegistry('controlActs',[
    controlSummary('Акты в работе',controlCounts(records.filter(record=>record.open),record=>record.stage,'stage')),
    controlSummary('Решения по актам',controlCounts(records,record=>record.decision,'decision')),
    controlSummary('Сроки актов',[['Просрочен этап или мера',records.filter(record=>record.late==='Да').length,['late','Да']]]),
    ...(master?[]:[controlSummary('Ждут вас',[['Акты с вашим действием',records.filter(record=>record.mine==='Да').length,['mine','Да']]])])
  ],[registryColumn('Акт'),registryColumn('Вид'),registryColumn('Маршрут · этап','stage'),registryColumn('Участок · заявка','area'),
    registryColumn('Продукция'),registryColumn('НП, шт.'),registryColumn('Решение','decision'),
    registryColumn('На этапе с · срок','late'),registryColumn('Сейчас у','owner'),...(master?[]:[registryColumn('Ждёт вас','mine')])],
    master ? records : records.map(record=>({...record,cells:[...record.cells,record.mine]})));
}
