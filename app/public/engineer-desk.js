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
    [t.id,t.assignee_name,t.due,t.card?.date,t.card?.np,t.act?.route?.stage,t.act?.route?.decision,t.act?.route?.owners,t.act?.route?.owner_roles,t.act?.route?.due,t.act?.route?.rechecks,
      t.act?.measures.map(m=>[m.completed,m.name,m.due,m.cycle])]));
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

function engineerRework(task) {
  const {act}=task, r=act.route;
  if (!r || act.status!=='open' || r.stage==='done') return null;
  const rounds=r.rechecks || [], last=rounds.at(-1);
  if (r.decision!=='Доработать' && !rounds.length && !r.reworked) return null;
  const pending=act.measures.filter(m=>!m.completed);
  const production=['work','await_actions'].includes(r.stage);
  const mine=r.options.some(o=>o.target!=='amend' && !o.back);
  const repeatFailed=last?.verdict==='Не соответствует';
  const returnedToTech=r.stage==='tech' && repeatFailed;
  const verdict=returnedToTech?'':last?.verdict;
  const labels={
    check:'Назначить повторный контроль', inspection:'У контролёра',
    await_actions:'Контроль пройден · ожидаются корректирующие действия',
    review:'Проверить результат', final:'На утверждении'
  };
  const status=returnedToTech?'Повторное несоответствие · у технолога':labels[r.stage] || r.label;
  const owners=production && pending.length ?
    [...new Map(pending.map(m=>[m.owner,{id:m.owner,name:m.name}])).values()] :
    [...new Set(r.owners.flatMap(owner=>owner==='Инженер ОТК' && controlData.engineers?.length ?
      controlData.engineers : [owner]))].map(name=>({name}));
  const due=r.due || (production ? pending.map(m=>m.due).filter(Boolean).sort()[0] : '');
  const cycle=actCycleNumber(act);
  const roles=r.owner_roles || [];
  const current=act.measures.filter(m=>(m.cycle ?? 0)===cycle-1);
  const progress=current.length?current.filter(m=>m.completed).length+' из '+current.length:'—';
  const total=cycle>1 && act.measures.length?(act.measures.length-pending.length)+' из '+act.measures.length:'';
  return {task,id:task.id,mine,status,verdict,cycle,due,rounds,roles,owners,progress,total,
    tone:returnedToTech?'red':r.stage==='review' && last?.verdict==='Соответствует'?'mint':mine?'amber':'lilac'};
}

function reworkReadings({task,rounds}) {
  const issues=task.act.route.issues || [];
  return issues.map((issue,index)=>{
    const readings=primaryReadings(task.card,issue.serial);
    const ambiguous=ambiguousReading(issues,issue,readings);
    const series=[readings[0]?.fact || '—'];
    for (const row of rounds) {
      const match=repeatFinding(row,issue,index);
      if (match) series.push(match.fact || '—');
    }
    const label=['№ '+issue.serial,issue.defect,!ambiguous && readings[0]?.parameter].filter(Boolean).join(' · ');
    return '<div>'+controlSub(label)+(ambiguous?resultLink(task.id):'')+
      escape(ambiguous?series.slice(1).map(value=>' → '+value).join(''):series.join(' → '))+'</div>';
  }).join('') || '—';
}

function reworkOwner(row) {
  const fallback=row.roles.join(' / ');
  const people=data.participants?.rows || [];
  const owners=row.owners.filter(o=>o.name && !row.roles.includes(o.name));
  return owners.map(({id,name})=>{
    const matches=people.filter(p=>id!=null?p.id===id:p.name===name);
    const person=matches.length===1?matches[0]:null;
    const position=person?.position?.trim();
    const department=person?.department?.trim();
    const title=position && department && !position.includes(department)?position+' · '+department:position || fallback;
    return '<div>'+(title?escape(title)+controlSub(name):escape(name))+'</div>';
  }).join('') || escape(fallback || '—');
}

function reworkVerdict(verdict) {
  return verdict==='Соответствует'?'<span class="rework-pass">Соответствует</span>':escape(verdict);
}

function reworkCard(row) {
  const {task,rounds,mine,cycle,tone,status,verdict,due}=row;
  const last=rounds.at(-1);
  return '<li><a class="engineer-item engineer-item-'+tone+' rework-card" href="#controlActs/'+task.id+'">'+
    '<strong>Акт '+escape(task.act.number)+'</strong> · Цикл '+cycle+
    '<p class="rework-status">'+escape(status)+'</p><b>'+escape(task.fields.product)+'</b>'+
    (last?'<small class="control-sub">'+(last.verdict?'ОК-КРК-':'Задание № ')+escape(last.task)+
      (verdict?' · '+reworkVerdict(verdict):'')+'</small>':'')+
    '<div class="control-sub">'+reworkOwner(row)+'</div>'+'<div class="engineer-item-foot">'+(engineerDeadline(due)||'Без срока')+
    '<span class="button '+(mine?'primary':'secondary')+'">Открыть акт →</span></div></a></li>';
}

let reworkFilter='all';

function reworkPanel(rows,expanded) {
  const keys=['all','mine','others'];
  const selected=!expanded && reworkFilter==='others'?'all':reworkFilter;
  const visible=rows.filter(row=>selected==='all' || row.mine===(selected==='mine'));
  const count=rows.filter(row=>row.mine).length;
  const filters=['Все','Требуют моих действий'];
  if (expanded) filters.push('Остальные');
  const counts=[rows.length,count,rows.length-count];
  const nav='<div class="rework-filters">'+filters.map((label,i)=>
    '<button type="button" class="button '+(keys[i]===selected?'primary':'secondary')+'" data-rework-filter="'+keys[i]+'" aria-pressed="'+(keys[i]===selected)+'">'+
    label+' · '+counts[i]+'</button>').join('')+'</div>';
  const empty='<p class="engineer-lane-empty">Нет актов по выбранному фильтру</p>';
  const title='Доработки и контроль';
  if (!expanded) return '<section class="card engineer-lane rework-lane"><header><h2>'+
    '<a href="#desk/rework" title="Развернуть таблицу">'+title+' →</a></h2><span>'+rows.length+'</span></header>'+
    nav+'<ul class="engineer-lane-list">'+visible.map(reworkCard).join('')+'</ul>'+(!visible.length?empty:'')+'</section>';
  return '<div class="rework-view"><div class="rework-heading"><a class="button secondary" href="#desk">← Вернуться на рабочий стол</a>'+
    '<h2>'+title+'</h2></div>'+nav+'<div class="control-table"><table><thead><tr>'+
    ['Акт','Изделие и операция','Этап','История замеров','Меры','Ответственный','Срок','Действие']
    .map(label=>'<th>'+label+'</th>').join('')+'</tr></thead><tbody>'+
    visible.map(row=>{
      const {task,cycle,status,verdict,progress,rounds,due,mine}=row;
      return '<tr class="engineer-item-'+row.tone+'"><td><b>'+escape(task.act.number)+'</b>'+controlSub('Цикл '+cycle)+'</td><td>'+
        escape(task.fields.product)+controlSub(controlOperation(task.fields))+'</td><td class="rework-status">'+escape(status)+
        (verdict?'<small class="control-sub">'+reworkVerdict(verdict)+'</small>':'')+'</td><td>'+reworkReadings(row)+
        rounds.filter(r=>r.verdict).map(r=>resultLink(r.task)).join(' · ')+
        '</td><td>'+progress+(row.total?controlSub('Всего: '+row.total):'')+'</td><td>'+reworkOwner(row)+'</td><td>'+(engineerDeadline(due)||'—')+
        '</td><td><a class="button '+(mine?'primary':'secondary')+'" href="#controlActs/'+task.id+'">Открыть акт</a></td></tr>';
    }).join('')+'</tbody></table></div>'+(!visible.length?empty:'')+'</div>';
}

function engineerDesk() {
  const requests = [...controlData.requests].sort(engineerByDue);
  const submitted = requests.filter(request=>request.state==='submitted');
  const unassigned = requests.filter(request=>request.state==='accepted' && request.unassigned_count>0);
  const tasks = [...controlData.tasks].sort(engineerByDue);
  const active = tasks.filter(task=>!task.card);
  const needsAct = task=>canAct('engineer') && Boolean(task.card.np && !task.repeat && !task.act);
  const results = tasks.filter(task=>task.card).sort((a,b)=>
    Number(needsAct(b))-Number(needsAct(a)) || b.card.date.localeCompare(a.card.date) || b.id-a.id);
  const acts=tasks.filter(t=>t.act?.status==='open' && t.act.route?.stage!=='done');
  const rework=acts.map(engineerRework).filter(Boolean).sort((a,b)=>Number(b.mine)-Number(a.mine) || engineerByDue(a,b));
  const reworkIds=new Set(rework.map(row=>row.id));
  const sync='<small id="engineer-sync" role="status"></small>';
  if (location.hash==='#desk/rework') return sync+reworkPanel(rework,true);
  const measures = employeeQueue().filter(item=>item.kind==='measure');
  return deskHeader(false)+sync+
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
    reworkPanel(rework,false)+
    engineerLane('Другие акты',acts.filter(t=>!reworkIds.has(t.id)),task=>engineerCard({title:'Акт '+task.act.number,body:task.fields.product,
      note:controlActStage(task).label,foot:task.act.route?.due?engineerDeadline(task.act.route.due):controlSub('От '+day(task.act.issued)),route:'controlActs/'+task.id,action:'Открыть акт',tone:controlActStage(task).assigned?'amber':'lilac'}),
      'Других актов нет')+
    '<div class="engineer-labels">'+inspectorLabels(inspectorOwnerSelector(controlData.tasks,'Кто оформил карту'))+'</div></div>'+
    (measures.length?reportCard('Мои корректирующие меры',fmt(measures.length),employeeQueueTable(measures)):'');
}
