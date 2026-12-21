'use strict';

const engineerByDue = (a,b)=>(a.due || '9999').localeCompare(b.due || '9999') || a.id-b.id;

function engineerDeadline(due) {
  if (!due) return '';
  const [label,tone] = deadlineTypes[queueDeadline(due)];
  return '<span class="queue-deadline '+tone+'">'+(tone==='red' ? label+' · ' : '')+day(due)+'</span>';
}

function engineerCard({title,body,note,foot,route,action,task,tone='mint'}) {
  return '<li class="engineer-item engineer-item-'+tone+'"><strong>'+escape(title)+'</strong>'+engineerRepeatBadge(task)+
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

function engineerRepeatBadge(task) {
  if (!task?.repeat) return '';
  const state=!task.card?'pending':task.card.np?'failed':'passed';
  const label={pending:'↻ Повторный контроль',failed:'! После доработки · Не соответствует',passed:'✓ После доработки · Соответствует'};
  return '<a class="repeat-badge '+state+'" href="#controlActs/'+task.repeat.parent+'">'+label[state]+
    '<span>Акт '+escape(task.repeat.number)+' ›</span></a>';
}

function engineerRechecks(tasks) {
  return JSON.stringify(tasks.filter(t=>t.repeat || t.act?.status==='open').map(t=>
    [t.id,t.assignee_name,t.due,t.card?.date,t.card?.np,t.act?.route?.stage]));
}

let checkingRechecks=false;
async function watchRechecks() {
  const panel=$('#engineer-sync');
  if (!panel || checkingRechecks || document.hidden || document.querySelector('dialog[open]')) return;
  checkingRechecks=true;
  const before=controlData;
  try {
    const next=await (await request('workflow')).json();
    if (before!==controlData || !panel.isConnected || next.user.id!==before.user.id || document.querySelector('dialog[open]')) return;
    panel.textContent='';
    if (engineerRechecks(before.tasks)!==engineerRechecks(next.tasks)) {
      const completed=next.tasks.find(t=>t.repeat && t.card && !before.tasks.some(prev=>prev.id===t.id && prev.card));
      controlData=next;
      controlRefreshedAt=new Date();
      render();
      if (completed) notify('Повторный контроль завершён · Акт '+completed.repeat.number+' · '+
        (completed.card.np?'Не соответствует':'Соответствует'),Boolean(completed.card.np));
    }
  } catch (error) {
    if (panel.isConnected) panel.textContent='Не удалось обновить статусы. Повторим автоматически.';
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
  const needsEngineer = task=>task.act.route?.options.some(o=>['inspection','final'].includes(o.target) && !o.back);
  const acts = tasks.filter(task=>task.act?.status==='open').sort((a,b)=>Number(needsEngineer(b))-Number(needsEngineer(a)));
  const actLabels={check:'Коррекция выполнена · назначьте контроль',inspection:'Повторный контроль в работе',
    await_actions:'Контроль пройден · ожидаются корректирующие действия',review:'Контроль пройден · требуется решение ОТК'};
  const measures = employeeQueue().filter(item=>item.kind==='measure');
  return deskHeader(false)+'<small id="engineer-sync" role="status"></small>'+
    engineerSummary(active,results)+'<div class="engineer-queues">'+
    engineerLane('На рассмотрении ОТК',submitted,request=>engineerRequestCard(request,false),'Новых заявок нет')+
    engineerLane('Требуется назначить задания',unassigned,request=>engineerRequestCard(request,true),'Все позиции распределены')+
    engineerLane('Задания у контролёров',active,task=>engineerCard({task,title:'Задание № '+task.id,body:task.fields.product,
      note:[task.assignee_name,controlOperation(task.fields),fmt(task.check_quantity)+' шт.'].join(' · '),
      foot:engineerDeadline(task.due),route:'workflow/'+task.id,action:'Открыть задание'}),'Открытых заданий нет')+
    engineerLane('Результаты контроля',results,task=>engineerCard({task,title:'ОК-КРК-'+task.id,body:task.fields.product,
      note:fmt(task.card.checked)+' шт. проверено · '+(task.card.np?'НП '+fmt(task.card.np)+' шт.':'Соответствует'),
      foot:controlSub(day(task.card.date)),route:needsAct(task)?'workflow/'+task.id+'/act':'controlResults/'+task.id,
      action:needsAct(task)?'Оформить акт':'Открыть карту',tone:needsAct(task)?'red':task.card.np?'lilac':'mint'}),'Карт контроля пока нет')+
    engineerLane('Акты в работе',acts,task=>engineerCard({title:'Акт '+task.act.number,body:task.fields.product,
      note:actLabels[task.act.route?.stage] || controlActStage(task).label,foot:task.act.route?.due?engineerDeadline(task.act.route.due):controlSub('От '+day(task.act.issued)),route:'controlActs/'+task.id,action:'Открыть акт',tone:needsEngineer(task)?'amber':'lilac'}),
      'Актов в работе нет')+
    '<div class="engineer-labels">'+inspectorLabels(inspectorOwnerSelector(controlData.tasks,'Кто оформил карту'))+'</div></div>'+
    (measures.length?reportCard('Мои корректирующие меры',fmt(measures.length),employeeQueueTable(measures)):'');
}
