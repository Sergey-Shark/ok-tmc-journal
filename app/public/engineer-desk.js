'use strict';

const engineerByDue = (a,b)=>(a.due || '9999').localeCompare(b.due || '9999') || a.id-b.id;

function engineerDeadline(due) {
  if (!due) return '';
  const [label,tone] = deadlineTypes[queueDeadline(due)];
  return '<span class="queue-deadline '+tone+'">'+(tone==='red' ? label+' · ' : '')+day(due)+'</span>';
}

function engineerCard({title,body,note,foot,route,action,tone='mint'}) {
  return '<li class="engineer-item engineer-item-'+tone+'"><strong>'+escape(title)+'</strong>'+
    '<p>'+escape(body)+'</p>'+controlSub(note)+'<div class="engineer-item-foot">'+foot+
    '<a class="button '+(tone==='amber' || tone==='red' ? 'primary' : 'secondary')+'" href="#'+route+'">'+action+'</a></div></li>';
}

function engineerRequestCard(request,assigning) {
  const areas = [...new Set(request.items.map(item=>item.fields.area).filter(Boolean))];
  const products = [...new Set(request.items.map(item=>item.fields.product))];
  const shown = products.slice(0,2).join(' · ') + (products.length>2 ? ' · ещё '+fmt(products.length-2) : '');
  return engineerCard({title:'Заявка № '+request.id+' · '+request.author,body:shown,
    note:[...areas,assigning ? 'Без задания '+fmt(request.unassigned_count)+' из '+fmt(request.items.length) : 'Позиций '+fmt(request.items.length)].join(' · '),
    foot:engineerDeadline(request.due),route:'requests/'+request.id,action:assigning?'Назначить задания':'Рассмотреть',tone:'amber'});
}

function engineerLane(title,items,renderItem,emptyMessage) {
  return '<section class="card engineer-lane"><header><h2>'+title+'</h2><span>'+fmt(items.length)+'</span></header>'+
    (items.length?'<ul class="engineer-lane-list">'+items.map(renderItem).join('')+'</ul>':'<p class="engineer-lane-empty">'+emptyMessage+'</p>')+'</section>';
}

function engineerSummary(active,results) {
  const today = controlData.today;
  const firstDay = new Date(today+'T00:00:00Z');
  firstDay.setUTCDate(firstDay.getUTCDate()-29);
  const cutoff = firstDay.toISOString().slice(0,10);
  const recent = results.filter(task=>task.card.date>=cutoff && task.card.date<=today);
  const defects = recent.flatMap(task=>actDefects(task));
  const rejected = recent.filter(task=>task.card.np);
  const workload = controlCounts(active,task=>task.assignee_name || '—',null,active.length);
  const defectCounts = controlCounts(defects,code=>code,null,4);
  const shift = [
    [results.filter(task=>task.card.date===today).length,'Карт оформлено сегодня'],
    [active.length,'Заданий в работе'],
    [active.filter(task=>task.due && task.due<today).length,'Просрочено заданий'],
    [results.filter(task=>task.card.np && !task.repeat && !task.act).length,'Требуется оформить акт']
  ];
  return '<div class="engineer-summary">'+controlSummary('Загрузка контролёров сейчас',workload)+
    controlSummary('Несоответствия за 30 дней',[['Карты с НП · '+fmt(rejected.length)+' из '+fmt(recent.length),rejected.length],...defectCounts])+
    '<section class="card control-summary"><h3>Смена сегодня</h3><dl class="engineer-shift">'+shift.map(([count,label])=>
      '<div><dt>'+label+'</dt><dd>'+fmt(count)+'</dd></div>').join('')+'</dl></section></div>';
}

function engineerRechecks(tasks) {
  const active=tasks.filter(t=>t.act?.status==='open' && t.act.route?.rechecks?.length &&
    ['inspection','review','tech'].includes(t.act.route.stage));
  active.sort((a,b)=>Number(b.act.route.stage==='review')-Number(a.act.route.stage==='review') ||
    b.act.route.rechecks.at(-1).task-a.act.route.rechecks.at(-1).task);
  return active.map(t=>{
    const route=t.act.route, row=route.rechecks.at(-1);
    const ready=route.stage==='review', waiting=route.stage==='inspection';
    const status=waiting?'Ожидается результат':ready?'Соответствует · проверьте результат':'Не соответствует · возвращено технологу';
    return '<article class="recheck-line '+(waiting?'pending':ready?'passed':'failed')+'"><div><b>'+
      escape(status)+'</b>'+controlSub(t.fields.product)+'</div><div>'+escape(row.author || row.assignee)+
      controlSub(waiting?'Срок · '+day(row.due):'Контроль завершён · '+day(row.date))+'</div>'+
      (waiting?controlLink('workflow/'+row.task,'Задание № '+row.task):resultLink(row.task))+
      '<a class="button secondary" href="#controlActs/'+t.id+'">Открыть акт '+escape(t.act.number)+'</a></article>';
  }).join('');
}

let checkingRechecks=false;
async function watchRechecks() {
  const panel=$('#engineer-rechecks');
  if (!panel || checkingRechecks || document.hidden || document.querySelector('dialog[open]')) return;
  checkingRechecks=true;
  const before=controlData;
  try {
    const next=await (await request('workflow')).json();
    if (before!==controlData || !panel.isConnected || next.user.id!==before.user.id || document.querySelector('dialog[open]')) return;
    panel.querySelector('small').textContent='';
    if (engineerRechecks(before.tasks)!==engineerRechecks(next.tasks)) {
      const completed=next.tasks.find(t=>t.repeat && t.card && !before.tasks.some(prev=>prev.id===t.id && prev.card));
      controlData=next;
      controlRefreshedAt=new Date();
      render();
      if (completed) notify('Повторный контроль завершён · Акт '+completed.repeat.number+' · '+
        (completed.card.np?'Не соответствует':'Соответствует'),Boolean(completed.card.np));
    }
  } catch (error) {
    if (panel.isConnected) panel.querySelector('small').textContent='Не удалось обновить статусы. Повторим автоматически.';
  } finally { checkingRechecks=false; }
}
setInterval(watchRechecks,15000);
document.addEventListener('visibilitychange',watchRechecks);

function engineerDesk() {
  const requests = [...controlData.requests].sort(engineerByDue);
  const submitted = requests.filter(request=>request.state==='submitted');
  const unassigned = requests.filter(request=>request.state==='accepted' && request.unassigned_count>0);
  const tasks = [...controlData.tasks].sort(engineerByDue);
  const active = tasks.filter(task=>!task.card);
  const needsAct = task=>canAct('engineer') && Boolean(task.card.np && !task.repeat && !task.act);
  const results = tasks.filter(task=>task.card).sort((a,b)=>
    Number(needsAct(b))-Number(needsAct(a)) || b.card.date.localeCompare(a.card.date) || b.id-a.id);
  const acts = tasks.filter(task=>task.act?.status==='open');
  const measures = employeeQueue().filter(item=>item.kind==='measure');
  const repeats=engineerRechecks(tasks);
  return deskHeader(false)+'<section id="engineer-rechecks" aria-live="polite"><small></small>'+
    (repeats?'<h2>Повторный контроль после доработки</h2>'+repeats:'')+'</section>'+engineerSummary(active,results)+'<div class="engineer-queues">'+
    engineerLane('На рассмотрении ОТК',submitted,request=>engineerRequestCard(request,false),'Новых заявок нет')+
    engineerLane('Требуется назначить задания',unassigned,request=>engineerRequestCard(request,true),'Все позиции распределены')+
    engineerLane('Задания у контролёров',active,task=>engineerCard({title:'Задание № '+task.id,body:task.fields.product,
      note:[task.assignee_name,controlOperation(task.fields),fmt(task.check_quantity)+' шт.'].join(' · '),
      foot:engineerDeadline(task.due),route:'workflow/'+task.id,action:'Открыть задание'}),'Открытых заданий нет')+
    engineerLane('Результаты контроля',results,task=>engineerCard({title:'ОК-КРК-'+task.id,body:task.fields.product,
      note:fmt(task.card.checked)+' шт. проверено · '+(task.card.np?'НП '+fmt(task.card.np)+' шт.':'Соответствует'),
      foot:controlSub(day(task.card.date)),route:needsAct(task)?'workflow/'+task.id+'/act':'controlResults/'+task.id,
      action:needsAct(task)?'Оформить акт':'Открыть карту',tone:needsAct(task)?'red':task.card.np?'lilac':'mint'}),'Карт контроля пока нет')+
    engineerLane('Акты в работе',acts,task=>engineerCard({title:'Акт '+task.act.number,body:task.fields.product,
      note:controlActStage(task).label,foot:controlSub(day(task.act.issued)),route:'controlActs/'+task.id,action:'Открыть акт',tone:'lilac'}),
      'Актов в работе нет')+
    '<div class="engineer-labels">'+inspectorLabels(inspectorOwnerSelector(controlData.tasks,'Кто оформил карту'))+'</div></div>'+
    (measures.length?reportCard('Мои корректирующие меры',fmt(measures.length),employeeQueueTable(measures)):'');
}
