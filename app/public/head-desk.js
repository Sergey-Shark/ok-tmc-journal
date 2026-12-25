'use strict';

const departmentPeriods = {year:'12 месяцев',quarter:'3 месяца',month:'Месяц',all:'Всё время'};
let departmentPeriod = 'year';
let headDeskChart = 'ring';
let headDeskCodeMode = "defects";
let headDeskRiskCell = '';
const headDeskNumber = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
const headDeskMonth = new Intl.DateTimeFormat('ru-RU',{month:'short',year:'2-digit',timeZone:'UTC'});
const headDeskMonthName = new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
const headDeskShare = (np,total)=>total ? np/total : 0;
const headDeskPercent = (np,total)=>total ? headDeskNumber.format(100*headDeskShare(np,total))+' %' : '—';
const headDeskArea = row=>String(row.values[17] || '').trim() || 'Участок не указан';

function headDeskMonths(today,count) {
  const [year,month] = today.split('-').map(Number);
  return Array.from({length:count},(_,index)=>
    new Date(Date.UTC(year,month-count+index,1)).toISOString().slice(0,7));
}

function headDeskInspectionCount(items) {
  return [items.length,items.filter(row=>number(row.values[20])>0).length];
}

function headDeskDays(from,to) {
  if (!from || !to) return null;
  const elapsed = (Date.parse(to.slice(0,10)+'T00:00:00Z')-Date.parse(from.slice(0,10)+'T00:00:00Z'))/86400000;
  return Number.isFinite(elapsed) && elapsed>=0 ? elapsed : null;
}

function headDeskDuration(days) {
  return days.length ? headDeskNumber.format(days.reduce((sum,value)=>sum+value,0)/days.length)+' дн.' : '—';
}

function headDeskAction(label,href) {
  return '<a class="text-button" href="'+href+'">'+label+' ›</a>';
}

function headDeskChartPanel(records,months,monthsLabel) {
  const [checked, np] = headDeskInspectionCount(records);
  const tabs = '<div class="headdesk-switch" aria-label="Вид графика">'+[['ring','Кольцо'],['bars','Столбцы']].map(([key,label])=>
    '<button type="button" class="button '+(headDeskChart===key?'primary':'secondary')+'" data-head-chart="'+key+'" aria-pressed="'+
    (headDeskChart===key)+'">'+label+'</button>').join('')+'</div>';
  if (!checked) return reportCard('Несоответствия по месяцам',monthsLabel,empty('За выбранный период проверок нет'),tabs);
  const seriesByMonth = groupBy(records,row=>row.values[1].slice(0,7));
  const monthly = months.map(month=>[month,...headDeskInspectionCount(seriesByMonth.get(month) || [])]);
  const peak = Math.max(1,...monthly.map(([,total])=>total));
  const chart = headDeskChart==='ring' ? '<div class="headdesk-ring-layout"><div class="headdesk-ring" role="img" aria-label="'+
    escape(np+' из '+checked+' проверок с несоответствием')+'" style="--share:'+100*headDeskShare(np,checked)+
    '%"><div><strong>'+headDeskPercent(np,checked)+'</strong><small>проверок с НП</small></div></div>'+
    '<dl class="desk-totals">'+[['Без НП',checked-np],['С НП',np],['Всего',checked]].map(([label,count])=>
      '<div><dt>'+label+'</dt><dd>'+fmt(count)+'</dd></div>').join('')+'</dl></div>' :
    legend(['Без НП','С НП'],['var(--control-mint)','var(--control-amber)'])+
    '<div class="headdesk-bars" role="region" aria-label="Проверки по месяцам" tabindex="0">'+monthly.map(([month,total,failed])=>{
      const date = new Date(month+'-01T00:00:00Z');
      const label = headDeskMonth.format(date);
      return '<div title="'+escape(headDeskMonthName.format(date)+': проверок '+fmt(total)+', с НП '+fmt(failed))+
        '"><div class="headdesk-bar-area"><div class="headdesk-bar-stack"><i style="height:'+
        (total-failed)/peak*110+'px"></i><i style="height:'+failed/peak*110+'px"></i></div></div><small>'+escape(label)+'</small></div>';
    }).join('')+'</div>';
  return reportCard('Несоответствия по месяцам',monthsLabel,chart,tabs);
}

function headDeskItems({requests,tasks,today},model) {
  const inspections=tasks.filter(t=>!t.card);
  const pendingActs=tasks.filter(t=>t.card?.np && !t.repeat && !t.act);
  const acts=tasks.filter(t=>t.act?.status==='open');
  const measures=acts.flatMap(task=>task.act.measures.filter(m=>!m.completed).map(measure=>({task,measure})));
  const items = [];
  for (const request of requests) {
    if (!['submitted','assigning'].includes(request.stage)) continue;
    const review = request.stage==='submitted';
    items.push({title:'Заявка № '+request.id+' · '+request.items.map(item=>item.fields.product).join(', '),
      note:request.author, due:request.due, type:'Заявки', decision:review, kind:review?'К рассмотрению':'Без задания',
      href:'#requests/'+request.id, action:review?'Рассмотреть':'Назначить'});
  }
  for (const task of pendingActs) {
    items.push({title:'Задание № '+task.id+' · '+task.fields.product,
      note:'Несоответствующая продукция · '+fmt(task.card.np)+' шт.',
      kind:'Требуется акт',type:'Акты',href:'#workflow/'+task.id+'/act',action:canAct('engineer')?'Оформить акт':'Открыть карту'});
  }
  for (const task of acts) {
    const stage = controlActStage(task);
    if (!stage.assigned || (!task.act.route && task.act.measures.some(measure=>!measure.completed))) continue;
    items.push({title:task.act.number+' · '+task.fields.product,note:stage.label,due:task.act.route?.due,
      decision:true,type:'Акты',kind:stage.index===4?'Ждёт вас':'Акт в работе',href:'#controlActs/'+task.id,
      action:'Открыть акт'});
  }
  for (const task of inspections.filter(task=>task.due && task.due<=today)) {
    items.push({title:'Задание № '+task.id+' · '+task.fields.product,note:task.assignee_name,due:task.due,
      type:'Задания ОТК',kind:'Контроль',href:'#workflow/'+task.id,action:'Открыть'});
  }
  for (const {task,measure} of measures.filter(({measure})=>measure.due && measure.due<=today)) {
    items.push({title:task.act.number+' · '+task.fields.product,note:measure.name,due:measure.due,type:'Акты',decision:measure.owner===controlData.user.id,kind:'Корректирующая мера',
      href:'#controlActs/'+task.id,action:'Открыть меру'});
  }
  for(const t of model.tasks){
    const working=['work','assigned','returned'].includes(t.state);
    const review=t.state==='review', transfer=working && t.extension;
    const decision=t.owner===model.user && (review || !!transfer);
    if(!decision && !(working && t.due.slice(0,10)<=today)) continue;
    items.push({title:t.number+' · '+t.title,type:'Поручения',decision,note:t.assigneeName,
      kind:review?'Отчёт':transfer?'Перенос срока':'Поручение',due:t.due,review,
      href:'#tracker/'+t.id+(decision&&transfer?'/manage':''),
      action:decision?(review?'Проверить отчёт':'Рассмотреть'):'Открыть'});
  }
  for(const item of items){
    const due=item.due||'';
    item.late=!item.review && !!due && (due.length===10 ? due<today : due<=model.now);
    item.sort=due.length===10?due+'T23:59':due||'9999';
  }
  return items.sort((a,b)=>Number(b.late)-Number(a.late)||a.sort.localeCompare(b.sort));
}

function showHeadDetail(title,body){
  const dialog=document.createElement('dialog');
  dialog.className='hd-detail';
  dialog.innerHTML='<div class="hd-pair"><h2>'+escape(title)+'</h2><button class="button secondary">Закрыть ×</button></div>'+
    '<div class="hd-list">'+(body||'За этот период записей нет')+'</div>';
  document.body.append(dialog);
  dialog.onclick=e=>{if(e.target.closest('button,a')) dialog.close();};
  const close=()=>dialog.close();
  window.addEventListener('hashchange',close,{once:true});
  dialog.onclose=()=>{window.removeEventListener('hashchange',close);dialog.remove();};
  dialog.showModal();
}

function headChanges({tasks,requests,previous_login,today},model,items){
  const start=previous_login ? previous_login*1000 : Date.parse(today+'T00:00+03:00');
  const groups=['Новые заявки','Новые акты','Проверки завершены','Поручения закрыты','Новые просрочки']
    .map(label=>({label,rows:[]}));
  function add(i,at,title,href){
    if(!at) return;
    // Audit dates are UTC, tracker events and deadlines are Moscow wall time.
    const ms=typeof at==='number'?at:Date.parse(at.replace(' ','T')+'Z');
    if(ms>=start && ms<=model.serverTime) groups[i].rows.push({ms,title,href});
  }
  for(const r of requests) add(0,r.submitted_at,'Заявка № '+r.id+' · '+r.items.map(x=>x.fields.product).join(', '),'#requests/'+r.id);
  for(const t of tasks){
    if(t.act) add(1,t.act.history.find(h=>h.action==='Оформлен акт ОК')?.at,t.act.number+' · '+t.fields.product,'#controlActs/'+t.id);
    add(2,t.recorded_at,'Задание № '+t.id+' · '+t.fields.product,'#workflow/'+t.id);
  }
  for(const t of model.tasks.filter(t=>t.state==='done')){
    const event=t.history.find(h=>h.label==='Результат принят');
    if(event) add(3,event.acceptedAt ?? Date.parse(event.at+':00+03:00'),t.number+' · '+t.title,'#tracker/'+t.id);
  }
  for(const item of items.filter(x=>x.late)){
    const due=item.due;
    const ms=due.length===10?Date.parse(due+'T00:00+03:00')+86400000:Date.parse(due+'+03:00');
    add(4,ms,item.title,item.href);
  }
  return {start,groups};
}

let headType='', headUser, overviewExpanded=false;
function resetHeadOverview(){
  overviewExpanded=false;
  headType='';
}
const headStamp=ms=>new Date(ms).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
function renderHeadSummary(model,assignments={}){
  const root=$('#head-summary');
  if(!root || !departmentDeskActive() || model.user!==controlData.user.id) return;
  if(headUser!==model.user){headUser=model.user;resetHeadOverview();}
  const items=headDeskItems(controlData,model);
  const {start,groups}=headChanges(controlData,model,items);
  const period=controlData.previous_login ? 'С прошлого входа · '+headStamp(start) : 'Сегодня, '+day(controlData.today)+' с 00:00';
  const types=['Акты','Задания ОТК','Заявки','Поручения'];
  const labels=['Требуют вашего решения','Требуют вашего внимания'];
  const line=x=>'<article class="headdesk-case'+(x.late?' late':'')+'"><div><strong>'+escape(x.title)+
    '</strong><small>'+(x.late?'<b>Просрочено · </b>':'')+escape([x.kind,x.note,x.due &&
      (day(x.due.slice(0,10))+' '+x.due.slice(11,16))].filter(Boolean).join(' · '))+
    '</small></div><a class="button secondary" href="'+escape(x.href)+'">'+x.action+'</a></article>';
  function draw(){
    const visible=items.filter(x=>!headType||x.type===headType);
    const halves=[visible.filter(x=>x.decision),visible.filter(x=>!x.decision)];
    const folded=!overviewExpanded;
    root.innerHTML=`<div class="hd-pair"><h2>Оперативная информация о состоянии процессов контроля качества</h2>
      <div class="hd-tools">
      <button class="button secondary" data-work-refresh>Обновить</button>${assignments.actions||''}
      <button class="button secondary" data-fold aria-controls="hd-documents" aria-expanded="${!folded}">${folded?'Развернуть ↓':'Свернуть ↑'}</button></div></div>
      ${model.unavailable?'<p>Поручения временно недоступны. Показаны данные операционного контроля.</p>':''}
      <p class="hd-period"><strong>События за период</strong> · ${period} МСК · Обновлено в ${headStamp(Date.parse(controlData.server_time)).slice(-5)} МСК</p>
      <div class="hd-metrics">${groups.map((g,i)=>`<button data-changes="${i}"><strong>${fmt(g.rows.length)}</strong>${g.label}</button>`).join('')}</div>
      ${assignments.panel?.()||''}
      <div id="hd-documents" ${folded?'hidden':''}>
      <div class="hd-pair"><strong>Открытые позиции · ${visible.length}</strong><div class="hd-tools">
      <button data-acts class="button ${headType==='Акты'?'primary':'secondary'}">Только акты · ${items.filter(x=>x.type==='Акты').length}</button>
      <select aria-label="Вид документа"><option value="">Все виды</option>${types.map(t=>`<option ${t===headType?'selected':''}>${t}</option>`).join('')}</select></div></div>
      <div class="hd-columns">${halves.map((list,i)=>`<div><h3>${labels[i]} · ${list.length}</h3>
        <div class="hd-list">${list.slice(0,3).map(line).join('')||'<small>Нет документов</small>'}</div>
        ${list.length>3?`<button class="text-button" data-all="${i}">Показать все (${list.length}) →</button>`:''}</div>`).join('')}</div></div>`;
    root.onchange=e=>{if(e.target.matches('select')){headType=e.target.value;draw();}};
    root.onclick=e=>{
      const b=e.target.closest('button');
      if(!b) return;
      if(b.hasAttribute('data-fold')){overviewExpanded=folded;draw();root.querySelector('[data-fold]').focus({preventScroll:true});}
      if(b.hasAttribute('data-acts')){headType=headType==='Акты'?'':'Акты';draw();}
      if(b.dataset.all) showHeadDetail(labels[b.dataset.all],halves[b.dataset.all].map(line).join(''));
      if(b.dataset.changes){
        const g=groups[b.dataset.changes];
        showHeadDetail(g.label+' · '+g.rows.length,g.rows.sort((a,b)=>b.ms-a.ms).map(x=>
          '<a class="headdesk-case" href="'+escape(x.href)+'">'+escape(x.title)+'<small>'+headStamp(x.ms)+' МСК</small></a>').join(''));
      }
    };
  }
  draw();
}

let headDeskRanks=[];
function headDeskCodes(records){
  const reverse=headDeskCodeMode==='causes', other=reverse?'defects':'causes';
  const label=(field,key)=>data[field==='defects'?'Код дефекта НП':'Код причины НП']?.[key]||key;
  const failed=records.filter(r=>number(r.values[20])>0);
  const counts=new Map();
  for(const row of failed){
    for(const code of row[headDeskCodeMode]){
      if(!counts.has(code)) counts.set(code,{name:label(headDeskCodeMode,code),code,n:0,pairs:new Map()});
      const group=counts.get(code);
      group.n++;
      for(const key of row[other].length?row[other]:[null]) group.pairs.set(key,(group.pairs.get(key)||0)+1);
    }
  }
  headDeskRanks=[...counts.values()].sort((a,b)=>b.n-a.n||a.name.localeCompare(b.name,'ru')).slice(0,5);
  const tabs='<div class="headdesk-switch">'+['Дефекты','Причины'].map((name,i)=>
    `<button class="button ${!!i===reverse?'primary':'secondary'}" aria-pressed="${!!i===reverse}" data-head-mode="${i?'causes':'defects'}">${name}</button>`).join('')+'</div>';
  const content=headDeskRanks.map((row,i)=>{
    row.related=[...row.pairs].sort((a,b)=>Number(!a[0])-Number(!b[0])||b[1]-a[1]).map(([code,n])=>[code?label(other,code):'Не указано',n]);
    const [related,n]=row.related[0];
    return `<button class="hd-code" data-head-code="${i}"><span title="${escape(row.code+' · '+row.name)}">${escape(row.name)}
      <i style="width:${100*row.n/headDeskRanks[0].n}%"></i></span><b>${row.n}</b>
      <span title="${escape(related)}">${escape(related)}</span><small>${n} ›</small></button>`;
  }).join('');
  return reportCard('Дефекты и причины','Топ-5 · '+departmentPeriods[departmentPeriod]+' · Проверок с НП — '+failed.length,
    content?`<div class="hd-codes ${reverse?'reverse':''}"><div class="hd-code"><span>${reverse?'Причина':'Дефект'}</span><small>Всего</small>
      <span>${reverse?'Частый дефект':'Частая причина'}</span><small>Из них</small></div>${content}</div>`:empty('За период нет проверок с кодами '+(reverse?'причин':'дефектов')),tabs);
}

function headDeskRiskPanel(rows,months) {
  const groups = [...groupBy(rows,headDeskArea)].sort((a,b)=>{
    const [leftTotal,leftNP] = headDeskInspectionCount(a[1]);
    const [rightTotal,rightNP] = headDeskInspectionCount(b[1]);
    return headDeskShare(rightNP,rightTotal)-headDeskShare(leftNP,leftTotal) || rightTotal-leftTotal;
  });
  if (!groups.length) return reportCard('Риски по участкам','Доля проверок с НП за последние 12 месяцев',
    empty('За последние 12 месяцев проверок нет'),headDeskAction('По операциям и участкам','#operations'));
  let selected = '';
  const lines = groups.map(([area,items])=>{
    const monthly = groupBy(items,row=>row.values[1].slice(0,7));
    return '<tr><th scope="row">'+escape(area)+'</th>'+months.map(month=>{
      const [checked,np] = headDeskInspectionCount(monthly.get(month) || []);
      const key = JSON.stringify([area,month]);
      const active = headDeskRiskCell===key;
      const title = area+' · '+headDeskMonthName.format(new Date(month+'-01T00:00:00Z'))+
        (checked?' · проверок '+fmt(checked)+', с НП '+fmt(np):' · нет проверок');
      if (active) selected = escape(title);
      return '<td><button type="button" class="headdesk-risk-cell '+(checked ? np?'np':'good':'')+
        '" style="--risk:'+100*headDeskShare(np,checked)+'%" title="'+escape(title)+'" aria-label="'+escape(title)+
        '" aria-pressed="'+active+'" data-head-risk="'+escape(key)+'"></button></td>';
    }).join('')+'</tr>';
  });
  const matrix = '<div class="headdesk-heat-scroll" role="region" aria-label="Карта рисков по участкам" tabindex="0"><table class="headdesk-heat"><thead><tr><th scope="col">Участок</th>'+
    months.map(month=>'<th scope="col" title="'+escape(headDeskMonthName.format(new Date(month+'-01T00:00:00Z')))+'">'+
      escape(headDeskMonth.format(new Date(month+'-01T00:00:00Z')).split(' ')[0])+'</th>').join('')+
    '</tr></thead><tbody>'+lines.join('')+'</tbody></table></div>';
  return reportCard('Риски по участкам','Доля проверок с НП за последние 12 месяцев',
    legend(['Нет проверок','Без НП','Есть НП'],['var(--border)','var(--control-mint)','var(--control-red)'])+
    matrix+'<p class="headdesk-risk-detail" role="status">'+(selected || 'Выберите месяц на карте, чтобы увидеть количество проверок и НП')+'</p>',
    headDeskAction('По операциям и участкам','#operations'));
}

function headDeskTiming(tasks,requestsById,today,months) {
  const count=months.length;
  const from=departmentPeriod==='all'?'':months[0];
  const previous=headDeskMonths(today,count*2)[0];
  const groups=['Рассмотрение заявки','Выдача задания контролёру','Ожидание начала контроля',
    'Проведение контроля','Оформление акта','От оформления до утверждения акта','Подача заявки → результат контроля']
    .map(label=>({label,rows:[],prior:[]}));
  function add(index,start,end,href,name) {
    if(!start||!end) return;
    const utc=s=>Date.parse(s.replace(' ','T')+'Z');
    const finish=utc(end), ms=finish-utc(start);
    if(!Number.isFinite(ms)||ms<0) return;
    const date=new Date(finish+10800000).toISOString().slice(0,10);
    if(date>today) return;
    if(date>=from) groups[index].rows.push({ms,href,name,date});
    else if(date>=previous) groups[index].prior.push({ms});
  }
  for(const r of requestsById.values()){
    add(0,r.submitted_at,r.reviewed_at,'#requests/'+r.id,'Заявка № '+r.id);
  }
  for(const t of tasks){
    const r=requestsById.get(t.request_id), start=t.card?.inspection_started_at||t.started_at;
    const link='#workflow/'+t.id, name='Задание № '+t.id;
    if(!t.repeat&&r?.state==='accepted'){
      add(1,r.reviewed_at,t.created,link,name);
      add(6,r.submitted_at,t.recorded_at,link,name);
    }
    add(2,t.created,start,link,name);
    add(3,start,t.recorded_at,link,name);
    if(t.act){
      const event=action=>t.act.history.find(h=>h.action===action)?.at;
      const issued=event('Оформлен акт ОК'), actLink='#controlActs/'+t.id;
      add(4,t.recorded_at,issued,actLink,t.act.number);
      add(5,issued,event('Утверждён акт ОК'),actLink,t.act.number);
    }
  }
  const mean=rows=>rows.length?rows.reduce((sum,r)=>sum+r.ms,0)/rows.length:null;
  function duration(ms){
    if(ms===null) return '—';
    if(ms<60000) return '&lt; 1 мин';
    const m=Math.round(ms/60000),h=Math.floor(m/60);
    if(h>=24) return Math.floor(h/24)+' дн. '+h%24+' ч';
    return (h?h+' ч ':'')+m%60+' мин';
  }
  const peak=Math.max(1,...groups.slice(0,6).map(g=>mean(g.rows)));
  const content=groups.map(({label,rows,prior},i)=>{
    const avg=mean(rows),before=mean(prior);
    const delta=before&&avg!==null?Math.round((avg/before-1)*100):null;
    const trend=delta===null?'—':delta===0?'0%':(delta>0?'↑ ':'↓ ')+Math.abs(delta)+'%';
    const bar=i===6?'':'<div class="headdesk-track"><i style="width:'+100*avg/peak+'%"></i></div>';
    const line='<span>'+label+bar+'</span><b>'+duration(avg)+'</b>'+
      '<span class="'+(delta>0?'slower':delta<0?'faster':'')+'">'+trend+'</span>';
    if(!rows.length) return '<div class="timing-row" title="Нет пар временных отметок">'+line+'</div>';
    return '<details><summary class="timing-row" title="Открыть документы · '+rows.length+'">'+line+'</summary>'+
      '<div class="timing-docs"><div><span>Документ · '+rows.length+'</span><span>Дата</span><span>Время</span></div>'+
      rows.sort((a,b)=>b.ms-a.ms).map(r=>'<a href="'+r.href+'"><span>'+escape(r.name)+'</span><span>'+
        day(r.date)+'</span><span>'+duration(r.ms)+'</span></a>').join('')+'</div></details>';
  }).join('');
  return reportCard('Сроки проведения контроля','Среднее за период · '+(from?'изменение к предыдущему периоду':'всё время'),
    '<div class="control-timing">'+content+'</div><small>Нажмите на этап для детализации. Прочерк — нет данных.</small>');
}

function headDeskRanking(records) {
  const ranked = [...groupBy(records,headDeskArea)].map(([area,items])=>[area,...headDeskInspectionCount(items)])
    .sort((a,b)=>headDeskShare(b[2],b[1])-headDeskShare(a[2],a[1]) || b[1]-a[1]);
  return reportCard('Рейтинг участков','Доля проверок с НП за выбранный период',
    reportTable(['Участок','Проверок','С НП','Доля'],ranked.map(([area,checked,np])=>
      [escape(area),fmt(checked),fmt(np),'<b class="headdesk-rate">'+headDeskPercent(np,checked)+'</b>'])),
    headDeskAction('Аналитика','#operations'));
}

function headDeskFlow(requests,inspections,pendingActs,acts) {
  const now=Date.parse(controlData.server_time);
  const steps=['Рассмотрение','Выдача задания','Контроль','Оформление','Согласование','Мероприятия','Утверждение']
    .map(label=>({label,docs:[]}));
  function add(index,title,href,stamp,due,note,unit=''){
    const start=stamp && Date.parse(stamp.includes(' ')?stamp.replace(' ','T')+'Z':stamp);
    const age=Number.isFinite(start)&&start<=now?now-start:null;
    steps[index].docs.push({title,href,age,due,late:queueDeadline(due)==='late',note,unit});
  }
  for(const r of requests){
    const review=r.stage==='submitted';
    if(review||r.stage==='assigning') add(review?0:1,'Заявка № '+r.id,'#requests/'+r.id,
      review?r.submitted_at:r.reviewed_at,r.due,r.author);
  }
  for(const t of inspections) add(2,'Задание № '+t.id,'#workflow/'+t.id,t.created,t.due,t.assignee_name);
  for(const t of pendingActs) add(3,'Карта ОК-КРК-'+t.id,'#workflow/'+t.id+'/act',t.recorded_at,null,t.fields.product);
  for(const t of acts){
    const a=t.act,r=a.route,stage=controlActStage(t);
    const open=a.measures.filter(m=>!m.completed);
    const index=stage.index===4?6:open.length?5:4;
    const due=[r?.due,...open.map(m=>m.due)].filter(Boolean).sort()[0];
    const event=r?.events.at(-1)?.at;
    const history=r?a.history.find(h=>h.action==='Оформлен акт ОК'):
      a.history.filter(h=>h.action!=='Выполнена корректирующая мера').at(-1);
    const roles=r?.owner_roles||stage.owners;
    const fallback=roles.length && roles.every(role=>role.includes('ОТК'))?'ОТК':
      roles.length?'Роль · '+roles.join(' / '):'Подразделение не указано';
    const unit=r?.owner_department || fallback;
    const owners=index===5?[...new Set(open.map(m=>m.name))]:stage.owners;
    add(index,a.number,'#controlActs/'+t.id,event||history?.at,due,
      [r?.label||stage.label,...owners].filter(Boolean).join(' · '),unit);
  }
  function time(age){
    if(age===null||age===undefined) return '—';
    const minutes=Math.floor(age/60000),hours=Math.floor(minutes/60);
    if(hours>=24) return Math.floor(hours/24)+' дн. '+hours%24+' ч';
    return hours?hours+' ч '+minutes%60+' мин':minutes?minutes+' мин':'&lt; 1 мин';
  }
  const badge=n=>'<span class="flow-badge">Просрочено · '+n+'</span>';
  let total=0;
  for(const step of steps){
    step.docs.sort((a,b)=>(b.age??-1)-(a.age??-1));
    step.late=step.docs.filter(d=>d.late).length;
    total+=step.late;
  }
  const lanes=['Контроль продукции','Акты несоответствия'].map((name,lane)=>
    '<h3>'+name+'</h3><div class="flow-steps" style="--columns:'+(lane?4:3)+'">'+
    steps.map(({label,docs,late},i)=>(i>=3)!==!!lane?'':'<button type="button" aria-expanded="false" aria-controls="flow-'+i+'" data-flow="'+i+'">'+
      '<span>'+label+'</span><div><b>'+docs.length+'</b>'+(late?badge(late):'')+'</div><small>Макс. '+time(docs[0]?.age)+'</small></button>').join('')+'</div>').join('');
  function list(docs){
    return docs.map(d=>'<a class="flow-line" href="'+d.href+'"><span>'+escape(d.title)+'<small>'+escape(d.note)+'</small></span>'+
      '<span class="'+(d.late?'flow-late':'')+'">'+(d.late?'Просрочено':d.due?'До '+day(d.due):'Без срока')+'</span><span>'+time(d.age)+'</span></a>').join('');
  }
  function detail({label,docs},i){
    if(!docs.length) return '<p>На этом этапе нет документов</p>';
    const grouped=i===4;
    let html='<h3>'+label+' · '+docs.length+'</h3><div class="flow-line flow-cols">'+
      (grouped?'<span>Подразделение или роль</span><span>Актов</span><span>Макс. время</span>':
      '<span>Документ</span><span>Срок</span><span>На этапе</span>')+'</div>';
    if(!grouped) return html+list(docs);
    const groups=[...groupBy(docs,d=>d.unit)].sort((a,b)=>b[1].length-a[1].length);
    return html+groups.map(([name,items])=>'<details><summary class="flow-line"><span>'+escape(name)+
      '</span><span><i style="width:'+50*items.length/groups[0][1].length+'px"></i>'+items.length+
      '</span><span>'+time(items[0].age)+'</span></summary>'+list(items)+'</details>').join('');
  }
  return reportCard('Текущее состояние процессов ОТК','Открытые документы · Макс. — время на текущем этапе',
    '<div class="head-flow">'+lanes+steps.map((step,i)=>'<div id="flow-'+i+'" class="flow-detail" hidden>'+
      detail(step,i)+'</div>').join('')+'</div>',total?badge(total):'<span class="flow-ok">Нет просрочек</span>');
}

function departmentDesk() {
  const {tasks,requests,today} = controlData;
  const chosenMonths = headDeskMonths(today,{year:12,quarter:3,month:1}[departmentPeriod] || 12);
  const after = departmentPeriod==='all' ? '' : chosenMonths[0]+'-01';
  const inPeriod = date=>date && date>=after && date<=today;
  const inspections = tasks.filter(task=>!task.card);
  const closed = tasks.filter(task=>inPeriod(task.card?.date));
  const acts = tasks.filter(task=>task.act?.status==='open');
  const pendingActs = tasks.filter(task=>task.card?.np && !task.repeat && !task.act);
  const measures = acts.flatMap(task=>task.act.measures.filter(measure=>!measure.completed).map(measure=>({task,measure})));
  const lateInspections = inspections.filter(task=>queueDeadline(task.due)==='late');
  const lateMeasures = measures.filter(({measure})=>queueDeadline(measure.due)==='late');
  const requestsById = new Map(requests.map(request=>[request.id,request]));
  const durationValues = closed.map(task=>headDeskDays(requestsById.get(task.request_id)?.created,task.card.date))
    .filter(days=>days!==null);
  const average = headDeskDuration(durationValues);
  const checks = rows.filter(row=>row.values[1] && row.values[1]<=today && number(row.values[19])>0);
  const records = checks.filter(row=>inPeriod(row.values[1]));
  const [checked,np] = headDeskInspectionCount(records);
  const approval = acts.filter(task=>controlActStage(task).index===4).length;
  const tiles = [
    [null,'Доля проверок с НП',headDeskPercent(np,checked),'defects','amber',fmt(np)+' из '+fmt(checked)+' проверок'],
    [null,'Проверок за период',fmt(checked),'scan','lilac',fmt(checked-np)+' без выявленных НП'],
    [null,'Заявка → карта',average,'clock','lilac',fmt(durationValues.length)+' карт с датой заявки'],
    [null,'Акты несоответствия в работе',fmt(acts.length),'journal','red',fmt(approval)+' на утверждении · '+fmt(lateMeasures.length)+' просроченных мер'],
    [null,'Открытые задания ОТК',fmt(inspections.length),'check','mint',fmt(lateInspections.length)+' просрочено']
  ];
  const riskMonths = headDeskMonths(today,12);
  const chartMonths = departmentPeriod==='all' ?
    [...new Set(records.map(row=>row.values[1].slice(0,7)))].sort() : chosenMonths;
  return deskHeader(true)+'<div class="headdesk-kpis">'+deskKpis(tiles)+'</div>'+
    '<section id="head-summary" class="card">Загрузка оперативной информации…</section>'+
    actNotices()+
    '<div class="department-desk-grid headdesk-panels">'+
    headDeskChartPanel(records,chartMonths,'Проверки с НП и без НП · '+departmentPeriods[departmentPeriod].toLowerCase())+
    headDeskCodes(records)+
    headDeskRiskPanel(checks.filter(row=>row.values[1]>=riskMonths[0]+'-01'),riskMonths)+
    headDeskTiming(tasks,requestsById,today,chosenMonths)+headDeskRanking(records)+
    headDeskFlow(requests,inspections,pendingActs,acts)+'</div>'+
    '<div class="dc" id="dc-dashboard"><p>Загрузка показателей отдела…</p></div>'+
    '<section id="otk-calendar"></section>';
}

function handleHeadDeskClick(control) {
  if(control.hasAttribute('data-flow')){
    const root=control.closest('.head-flow');
    for(const button of root.querySelectorAll('[data-flow]')){
      const show=button===control && button.getAttribute('aria-expanded')!=='true';
      button.setAttribute('aria-expanded',String(show));
      root.querySelector('#flow-'+button.dataset.flow).hidden=!show;
    }
    return true;
  }
  if(control.dataset.headMode){
    headDeskCodeMode=control.dataset.headMode;
    render();
    document.querySelector('[data-head-mode="'+headDeskCodeMode+'"]')?.focus({preventScroll:true});
    return true;
  }
  if(control.dataset.headCode){
    const row=headDeskRanks[Number(control.dataset.headCode)];
    showHeadDetail(row.code+' · '+row.name, row.related.map(([label,count])=>
      '<p class="hd-pair"><span>'+escape(label)+'</span><b>'+fmt(count)+' из '+fmt(row.n)+'</b></p>').join('')+
      '<small>Считаются проверки с НП. Коды из одной записи учитываются вместе. При нескольких кодах сумма может превышать число проверок.</small>');
    return true;
  }
  if (!control.matches('[data-head-chart],[data-head-risk]')) return false;
  const {headChart,headRisk} = control.dataset;
  if (headChart) headDeskChart = headChart;
  if (headRisk) headDeskRiskCell = headDeskRiskCell===headRisk ? '' : headRisk;
  const heat = control.closest('.headdesk-heat-scroll');
  const scroll = heat?.scrollLeft || 0;
  render();
  if (heat) $('.headdesk-heat-scroll').scrollLeft = scroll;
  const focus = [...document.querySelectorAll('[data-head-chart],[data-head-risk]')].find(button=>
    headChart ? button.dataset.headChart===headChart :
      button.dataset.headRisk===headRisk);
  focus?.focus({preventScroll:true});
  return true;
}
