'use strict';
const DeskCenter=(()=>{
  let state, timer, sequence=0;
  const filter={period:'all',from:'',to:'',person:'',category:''};
  let messageKind='',unreadOnly=false,archive=false,decisionsOnly=false,search='';
  const labels={day:'Сегодня',week:'Неделя',month:'Месяц',quarter:'Квартал',year:'Год',all:'Всё время',range:'Свой период'};
  const e=v=>escape(v);
  const el=id=>document.getElementById(id);
  const stamp=v=>v?day(v.slice(0,10))+' · '+v.slice(11,16):'Без срока';
  const options=(pairs,v)=>pairs.map(([k,label])=>`<option value="${e(k)}" ${String(k)===v?'selected':''}>${e(label)}</option>`).join('');
  const percent=(n,total)=>total?Math.round(100*n/total)+'%':'—';
  const late=w=>w.due&&w.due<state.now;
  const categories=['Поручения','Задания ОТК','Акты','Мероприятия','Проверки отчётов','Заявки'];
  const dateOnly=d=>d.toISOString().slice(0,10);
  function range(){
    const today=state.now.slice(0,10), d=new Date(today+'T00:00Z');
    switch(filter.period){
      case 'range': return [filter.from,filter.to||today];
      case 'all': return ['',today];
      case 'week': d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);break;
      case 'month': d.setUTCDate(1);break;
      case 'quarter': d.setUTCMonth(Math.floor(d.getUTCMonth()/3)*3,1);break;
      case 'year': d.setUTCMonth(0,1);break;
    }
    return [dateOnly(d),today];
  }
  function metrics(rows){
    const done=rows.filter(t=>t.accepted&&t.sent);
    const count=test=>done.filter(test).length;
    const sum=k=>rows.reduce((n,t)=>n+t[k],0);
    const delay=done.filter(t=>t.sent>t.due);
    const duration=(list,start)=>{
      if(!list.length) return '—';
      const total=list.reduce((n,t)=>n+Math.max(0,Date.parse(t.sent+'Z')-Date.parse(t[start]+'Z')),0);
      const minutes=Math.round(total/list.length/60000);
      return minutes<60?minutes+' мин':(minutes/60).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ч';
    };
    return {done:done.length,late:delay.length,original:count(t=>t.sent<=t.original),timely:done.length-delay.length,
      first:count(t=>!t.returns),returns:sum('returns'),requests:sum('requests'),approved:sum('approved'),moves:sum('moves'),
      duration:duration(done,'start'),delay:duration(delay,'due')};
  }
  function kpi(label,value,tone=''){
    return `<div class="dc-kpi ${tone}"><span>${label}</span><b>${value}</b></div>`;
  }
  function workload(){
    const groups=new Map(state.people.map(p=>[p.id,{...p,items:[]}]));
    for(const item of state.work){
      if(!groups.has(item.person)) groups.set(item.person,{id:0,name:'Без персонального назначения',items:[]});
      groups.get(item.person).items.push(item);
    }
    const rows=[...groups.values()].sort((a,b)=>b.items.length-a.items.length||a.name.localeCompare(b.name,'ru'));
    const max=Math.max(1,...rows.map(p=>p.items.length));
    return `<section class="dc-box"><div class="dc-title"><h2>Загрузка сотрудников</h2><button data-dc="refresh">Обновить</button></div>
      <p>На ${stamp(state.now)} МСК · нажмите на сотрудника</p>
      <div class="dc-kpis">${kpi('Всего работ',state.work.length)}${kpi('С назначением',state.work.filter(w=>w.person).length,'mint')}${kpi('Просрочено',state.work.filter(late).length,'red')}</div>
      <div class="dc-scroll"><table><thead><tr><th>Сотрудник</th><th>Всего</th><th>Поруч.</th><th>ОТК</th><th>Акты</th><th>Меры</th><th>Прочие</th><th>Проср.</th></tr></thead><tbody>
      ${rows.map(p=>{
        const over=p.items.filter(late).length;
        const counts=categories.map(k=>p.items.filter(w=>w.kind===k).length);
        return `<tr><td><button class="dc-person" data-person="${p.id}">${e(p.name)}</button><div class="dc-bar"><i style="width:${100*p.items.length/max}%"></i></div></td><td><b>${p.items.length}</b></td>
          ${[...counts.slice(0,4),counts[4]+counts[5]].map(n=>'<td>'+(n||'—')+'</td>').join('')}<td class="${over?'red':''}">${over||'—'}</td></tr>`;
      }).join('')}</tbody></table></div>
      <p>Прочие — проверка отчётов и заявки. Длина полосы показывает число работ относительно максимума. Паузы исключены.</p></section>`;
  }
  function discipline(){
    const [from,to]=range();
    const categories=[...new Set(state.stats.map(t=>t.category).filter(Boolean))].sort();
    const rows=state.stats.filter(t=>(!filter.person||String(t.person)===filter.person)&&(!filter.category||filter.category===t.category));
    const selected=rows.filter(t=>{
      const date=(t.accepted||t.start).slice(0,10);
      return date>=from&&date<=to;
    });
    const total=metrics(selected);
    const people=[...new Map(state.stats.map(t=>[t.person,t.name])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'ru'));
    const results=people.map(([id,name])=>({id,name,rows:selected.filter(t=>t.person===id)})).filter(p=>p.rows.length)
      .map(p=>({...p,...metrics(p.rows)})).sort((a,b)=>(b.done?b.timely/b.done:-1)-(a.done?a.timely/a.done:-1)||b.done-a.done);
    const trend=new Map();
    for(const t of selected.filter(t=>t.accepted)) {
      const month=t.accepted.slice(0,7);
      if(!trend.has(month)) trend.set(month,[]);
      trend.get(month).push(t);
    }
    return `<section class="dc-box"><div class="dc-title"><h2>Исполнительская дисциплина</h2>
      <select aria-label="Период дисциплины" data-dc-filter="period">${options(Object.entries(labels),filter.period)}</select></div>
      <div class="dc-tools">${filter.period==='range'?['from','to'].map((k,i)=>`<label>${i?'По':'С'} <input type="date" data-dc-filter="${k}" value="${e(filter[k])}"></label>`).join(''):''}
      <select aria-label="Сотрудник" data-dc-filter="person">${options([['','Все сотрудники'],...people],filter.person)}</select>
      <select aria-label="Категория" data-dc-filter="category">${options([['','Все категории'],...categories.map(k=>[k,k])],filter.category)}</select></div>
      ${from>to?'<p class="red">Дата начала должна быть не позже даты окончания</p>':''}
      <div class="dc-kpis">${kpi('Принято',total.done)}${kpi('В исходный срок',percent(total.original,total.done))}${kpi('В согласованный',percent(total.timely,total.done),'mint')}${kpi('С первого раза',percent(total.first,total.done))}</div>
      <div class="dc-scroll"><table><thead><tr><th>Ответственный</th><th>Принято</th><th>В срок</th><th>Опозд.</th><th>Возвраты</th><th>Переносы</th></tr></thead><tbody>
      ${results.map(p=>`<tr><td><button class="dc-person" data-person="${p.id}">${e(p.name)}</button></td><td>${p.done}</td><td class="mint">${percent(p.timely,p.done)}</td><td class="${p.late?'red':''}">${p.late}</td><td>${p.returns}</td><td>${p.moves}</td></tr>`).join('')}</tbody></table>
      ${results.length?'':'<p>Поручений за выбранный период нет.</p>'}</div>
      <p>Среднее время выполнения <b>${total.duration}</b> · средняя просрочка <b>${total.delay}</b> · запросов переноса <b>${total.requests}</b>, согласовано <b>${total.approved}</b></p>
      <details><summary>Динамика по месяцам и методика расчёта</summary>
      ${[...trend].sort(([a],[b])=>b.localeCompare(a)).map(([m,list])=>{
        const v=metrics(list);
        return `<p>${m.slice(5)}.${m.slice(0,4)} · принято ${v.done} · в срок ${v.timely} (${percent(v.timely,v.done)}) · с первого раза ${v.first}</p>`;
      }).join('')}
      <p>Период учитывает дату приёмки, для открытых поручений — дату назначения. Сроки и длительность считаются до последней сдачи принятого отчёта, включая доработки. Просрочка усредняется только по опоздавшим. Возвраты и изменения сроков показаны за всю историю выбранных поручений по текущему ответственному. Отменённые исключены.</p></details></section>`;
  }
  function person(id){
    const employee=state.people.find(p=>p.id===id);
    const items=state.work.filter(w=>(w.person||0)===id).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999'));
    const [from,to]=range();
    const done=state.stats.filter(t=>t.person===id&&t.accepted&&t.accepted.slice(0,10)>=from&&t.accepted.slice(0,10)<=to);
    const completed=state.finished.filter(w=>w.person===id&&w.date>=from&&w.date<=to);
    const dlg=el('dc-dialog');
    dlg.innerHTML=heading(e(employee?.name||'Без персонального назначения'))+
      `<p>${e(employee?.position)} · открыто ${items.length} · просрочено ${items.filter(late).length}</p>
      ${employee?`<a class="dc-link" href="#tracker/new/${id}">＋ Поставить задачу</a>`:''}
      ${items.map(w=>`<a class="dc-row" href="${w.href}"><b>${w.kind} · ${e(w.title)}</b><span class="${late(w)?'red':''}">${stamp(w.due)} · ${e(w.label)}</span></a>
      ${w.kind==='Поручения'&&state.owned.includes(w.href)?`<a class="dc-link" href="${w.href}/manage">Переназначить</a>`:''}`).join('')}
      ${employee?`<details><summary>Оформленные карты и выполненные меры · ${labels[filter.period]} · ${completed.length}</summary>${completed.map(w=>`<a class="dc-row" href="${w.href}">${e(w.title)} · ${day(w.date)}</a>`).join('')}</details>`:''}
      ${employee?`<details><summary>Принятые поручения · ${labels[filter.period]} · ${done.length}</summary>${done.map(t=>`<a class="dc-row" href="#tracker/${t.id}">${e(t.number)} · ${e(t.title)} · ${stamp(t.accepted)}</a>`).join('')}</details>`:''}`;
    dlg.dataset.mode='person';
    dlg.showModal();
  }
  const heading=title=>`<div class="dc-title"><h2>${title}</h2><button data-dc="close" aria-label="Закрыть">✕</button></div>`;
  const colors={'':'#c3bcff','Поручения':'#adabff','Задания ОТК':'#89cdff','Заявки':'#74e3cd',
    'Акты':'#ffb080','Согласования':'#e5acff','Мероприятия':'#a9de93','Комментарии':'#ffafd3',
    'Напоминания':'#ffda79','Просрочено':'#ff908c'};
  const kindName=k=>k==='Акты'?'Акты ОК':k||'Все';
  const normalized=s=>s.toLocaleLowerCase('ru').replaceAll('ё','е');
  const section=()=>state.messages.filter(m=>m.archived===archive&&(!messageKind||m.kind===messageKind));
  function results(){
    const terms=normalized(search).trim().split(/\s+/);
    const messages=section().filter(m=>{
      if((unreadOnly&&m.read)||(decisionsOnly&&!m.decision)) return false;
      const text=normalized([m.title,m.detail,m.participants].join(' '));
      return terms.every(t=>text.includes(t));
    });
    const today=state.now.slice(0,10),yesterday=dateOnly(new Date(Date.parse(today+'T00:00Z')-86400000));
    let group='';
    el('dc-list').innerHTML=messages.map(m=>{
      const date=m.at.slice(0,10),label=date===today?'Сегодня':date===yesterday?'Вчера':'Ранее';
      const header=group===label?'':`<h3>${label}</h3>`;
      group=label;
      return `${header}<article class="dc-notice ${m.read?'':'new'}" style="--kind:${colors[m.kind]}">
        <a data-read="${m.id}" href="${e(m.href)}"><span>${e(kindName(m.kind))} · ${stamp(m.at)}${m.decision?' · Требует решения':''}</span>
        <b>${e(m.title)}</b>${e(m.detail)}</a>
        ${m.read?'':`<button data-read="${m.id}">Прочитано</button>`}
        <button data-dc="move" data-id="${m.id}">${archive?'Восстановить':'В архив'}</button></article>`;
    }).join('')||'<p>Уведомлений нет</p>';
    el('dc-total').textContent='Найдено '+messages.length+' · МСК';
  }
  function inbox(){
    const dlg=el('dc-dialog'),top=dlg.scrollTop;
    const active=el('dc-search'),focus=active&&active===document.activeElement;
    const pool=state.messages.filter(m=>m.archived===archive&&(archive||!m.read));
    dlg.dataset.mode='inbox';
    dlg.innerHTML=heading('Центр уведомлений')+`<div class="dc-kinds">${Object.keys(colors).map(k=>
      `<button data-dc="kind" data-kind="${k}" style="--kind:${colors[k]}" aria-pressed="${messageKind===k}">${kindName(k)}
      <b>${pool.filter(m=>!k||m.kind===k).length}</b></button>`).join('')}</div>
      <div class="dc-tools"><input id="dc-search" type="search" aria-label="Поиск уведомлений" placeholder="Номер, название или сотрудник" value="${e(search)}">
      ${archive?'':`<button data-dc="unread" aria-pressed="${unreadOnly}">Непрочитанные</button>`}
      <button data-dc="decision" aria-pressed="${decisionsOnly}">Требуют моего решения</button>
      <button data-dc="archive" aria-pressed="${archive}">Архив · ${state.messages.filter(m=>m.archived).length}</button></div>
      <div class="dc-tools">${archive?'В архиве':`<button data-dc="all" ${section().some(m=>!m.read)?'':'disabled'}
      title="Отметить весь раздел независимо от поиска и фильтров">${messageKind?'Прочитать раздел':'Прочитать все'}</button>
      Напоминать за ${[24,3,1].map(n=>`<label><input type="checkbox" data-hour="${n}" ${state.hours.includes(n)?'checked':''}> ${n} ч</label>`).join('')}`}
      <span id="dc-total"></span></div><div id="dc-list"></div>`;
    results();
    if(!dlg.open) dlg.showModal();
    if(focus){
      el('dc-search').focus();
      el('dc-search').setSelectionRange(active.selectionStart,active.selectionEnd);
    }
    dlg.scrollTop=top;
  }
  document.addEventListener('input',ev=>{
    if(ev.target.id==='dc-search'&&state){search=ev.target.value;results();}
  });
  function paint(){
    const count=state.messages.filter(m=>!m.read).length;
    el('dc-number').textContent=count;
    el('dc-bell').setAttribute('aria-label','Уведомления · '+count);
    document.querySelectorAll('[data-dc="inbox"]').forEach(b=>b.textContent='Уведомления · '+count);
    const panel=el('dc-dashboard');
    if(panel) WorkCalendar.update(state);
    if(panel&&!panel.matches(':focus-within')){
      const scroll=[...panel.querySelectorAll('.dc-scroll')].map(n=>n.scrollTop);
      const expanded=panel.querySelector('details')?.open;
      panel.innerHTML=workload()+discipline();
      panel.querySelectorAll('.dc-scroll').forEach((n,i)=>n.scrollTop=scroll[i]||0);
      if(expanded) panel.querySelector('details').open=true;
    }
    const dlg=el('dc-dialog');
    if(dlg.open&&dlg.dataset.mode==='inbox') inbox();
  }
  async function sync(body={}){
    if(!data.user) return;
    const token=++sequence;
    try{
      const payload={user:data.user.id,dashboard:!!el('dc-dashboard'),...body};
      const next=await (await postJSON('desk-center',payload)).json();
      if(token!==sequence||next.user!==data.user?.id) return;
      state=next;
      paint();
    }catch(error){
      if(token!==sequence) return;
      if(el('dc-dashboard')&&!state) el('dc-dashboard').innerHTML='<p>Данные недоступны</p><button data-dc="refresh">Повторить</button>';
      if(error.status===401||error.status===403) stop();
      else notify(error.message,true);
    }
  }
  function stop(){
    ++sequence;
    clearInterval(timer);
    WorkCalendar.reset();
    state=null;
    el('dc-bell').hidden=true;
    el('dc-dialog').close();
  }
  function mount(){
    if(!data.user||!data.shared) return stop();
    el('dc-bell').hidden=false;
    clearInterval(timer);
    sync();
    timer=setInterval(()=>{
      if(!document.hidden) sync();
    },60000);
  }
  document.addEventListener('click',async ev=>{
    const dlg=el('dc-dialog');
    const target=ev.target.closest('[data-dc],#dc-dashboard [data-person],[data-read],#dc-bell,#dc-dialog a');
    if(!target) return;
    const {dc,read,person:pid}=target.dataset;
    if(target.closest('#dc-dialog')&&target.matches('a')) dlg.close();
    if(dc==='close') return dlg.close();
    if(dc==='refresh') {target.blur();return sync();}
    if(target.id==='dc-bell'||dc==='inbox'){
      messageKind=search='';
      archive=decisionsOnly=unreadOnly=false;
      dlg.scrollTop=0;
      await sync();
      if(state) inbox();
      return;
    }
    if(!state) return;
    if(pid) return person(Number(pid));
    if(dc==='kind'){messageKind=target.dataset.kind;return inbox();}
    if(dc==='decision'){decisionsOnly=!decisionsOnly;return inbox();}
    if(dc==='archive'){archive=!archive;unreadOnly=false;return inbox();}
    if(dc==='move') return sync({archive:Number(target.dataset.id),archived:!archive});
    if(dc==='unread'){unreadOnly=!unreadOnly;inbox();}
    if(read||dc==='all') {
      if(read) state.messages.filter(m=>m.id===Number(read)).forEach(m=>m.read=true);
      const ids=read?[Number(read)]:section().filter(m=>!m.read).map(m=>m.id);
      if(ids.length) await sync({read:ids});
    }
  });
  document.addEventListener('change',ev=>{
    const input=ev.target;
    if(!state) return;
    if(input.dataset.dcFilter&&input.closest('#dc-dashboard')){
      filter[input.dataset.dcFilter]=input.value;
      el('dc-dashboard').lastElementChild.outerHTML=discipline();
    }
    if(input.dataset.hour) sync({hours:[...document.querySelectorAll('#dc-dialog [data-hour]:checked')].map(c=>Number(c.dataset.hour))});
  });
  return {mount,stop,sync};
})();
