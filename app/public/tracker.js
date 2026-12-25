'use strict';
const Tracker = (() => {
  const enabled = () => ['head','admin','engineer','inspector'].includes(data.user?.role);
  const e = value => escape(value);
  const link = (route,label,style='') => `<a class="tr-btn ${style}" href="#${route}">${e(label)}</a>`;
  const button = (action,label,style='') => `<button type="button" class="tr-btn ${style}" data-tr="${action}">${label}</button>`;
  const date = value => value ? day(value.slice(0,10))+' · '+value.slice(11,16) : '—';
  const dateKey = () => model.now.slice(0,10);
  const working = t => ['assigned','work','returned'].includes(t.state);
  const late = t => working(t) && t.due<=model.now;
  const mine = t => t.assignee===model.user || t.helper===model.user;
  const reviewing = t => t.owner===model.user && t.state==='review';
  const byTime = (a,b) => a.due.localeCompare(b.due);
  const roles = [['owner','Постановщик'],['assignee','Ответственный'],['helper','Соисполнитель']];
  function roleTags(t,userId) {
    if(userId==null) return '';
    return roles.filter(([key])=>t[key]===userId).map(([key,title])=>
      `<span class="tr-role tr-role-${key}">${title}</span>`).join('');
  }
  const badge = t => `<span class="tr-tag ${t.state}">${model.states[t.state]}</span>`;
  const priority = t => {
    const color=t.priority==='Срочный'?'tr-priority-urgent':t.priority==='Высокий'?'assigned':'review';
    return t.priority?`<span class="tr-tag ${color}">${e(t.priority)}</span>`:'';
  };
  const deadline = t => {
    if(!working(t)) return date(t.due);
    const end=Date.parse(t.due+':00+03:00');
    return `${date(t.due)}<span class="tr-clock" data-end="${end}"></span>`;
  };
  function tick(root) {
    const now=model.serverTime+performance.now()-model.loaded;
    for(const node of root.querySelectorAll('.tr-clock')) {
      const ms=Number(node.dataset.end)-now;
      const minutes=Math.floor(Math.abs(ms)/60000);
      const days=Math.floor(minutes/1440), hours=Math.floor(minutes/60)%24;
      const time=(days?days+' дн. ':'')+(hours?hours+' ч ':'')+(minutes?minutes%60+' мин':'меньше минуты');
      node.textContent=(ms<=0?'Просрочено на ':'Осталось ')+time;
      node.className='tr-clock '+(ms<=0?'tr-late':ms<86400000?'tr-soon':'');
    }
  }
  function trackTime(root) {
    tick(root);
    const timer=setInterval(()=>{
      if(!root.isConnected) clearInterval(timer);
      else tick(root);
    },10000);
  }
  const shade = n => n<30?'#ff998c':n<70?'#ffcb64':n<100?'#abaaff':'#72e2bb';
  const meter = t => `<div class="tr-meter"><progress style="accent-color:${shade(t.progress)}" value="${t.progress}" max="100"></progress>${t.progress}%</div>`;
  function autoProgress(t,done) {
    const total=t.checklist.length;
    const limit=t.state==='returned'?90:done<total?99:100;
    const pct=Math.min(limit,Math.round(100*done/total));
    return `<label class="tr-scale" style="--shade:${shade(pct)}">Готовность по чек-листу
      <strong>${pct}%</strong><progress style="width:100%;accent-color:var(--shade)" max="100" value="${pct}"></progress>
      ${t.state==='returned'?'<small>На доработке готовность ограничена 90% до повторной отправки.</small>':''}</label>`;
  }
  const slider = t => `<label class="tr-scale" style="--pct:${t.progress}%;--shade:${shade(t.progress)}">
    Готовность <strong>${t.progress}%</strong>
    <input type="range" min="0" max="100" name="progress" value="${t.progress}">
    </label>`;
  const open = t => 'tracker/'+t.id;
  const create = () => model.lead ? link('tracker/new','＋ Создать задачу','gold') : '';
  const emptyList = text => `<p class="tr-empty">${text}</p>`;
  const head = (title,actions='') => `<div class="tr-line"><h2>${title}</h2>${actions}</div>`;
  const choices = (arr,current) => arr.map(([id,text,disabled])=>
    `<option value="${e(id)}" ${String(id)===String(current)?'selected':''} ${disabled?'disabled':''}>${e(text)}</option>`).join('');
  const cycles = {'':'Без повтора',day:'Ежедневно',week:'Еженедельно',month:'Ежемесячно'};
  const closed = t => ['done','cancelled'].includes(t.state);
  const activeTask = t => !closed(t)&&!['draft','template'].includes(t.state);
  const pendingTag = t => t.extension?'<span class="tr-tag extension">Запрос переноса</span>':'';

  const inboxButton=()=>`<button class="tr-btn extension" type="button" data-dc="inbox">Уведомления · ${document.getElementById('dc-number').textContent}</button>`;
  function analytics() {
    const groups=new Map();
    for(const t of model.tasks.filter(t=>activeTask(t)||t.state==='done')) {
      if(!groups.has(t.assignee)) groups.set(t.assignee,{name:t.assigneeName,total:0,late:0,done:0,onTime:0,returns:0,moves:0});
      const g=groups.get(t.assignee);
      g.total++;
      if(late(t)) g.late++;
      g.moves+=t.transfers||0;
      g.returns+=t.history.filter(h=>h.label==='Возвращено на доработку').length;
      if(t.state==='done') {
        g.done++;
        const sent=t.history.slice().reverse().find(h=>h.label==='Отчёт направлен на проверку');
        if(sent&&sent.at<=t.due) g.onTime++;
      }
    }
    const rows=[...groups.values()].sort((a,b)=>b.late-a.late||b.total-a.total);
    return head('Исполнительная дисциплина',link('tracker','← Реестр'))+
      `<section class="tr-box"><p>Все доступные поручения за всё время по текущему ответственному. Черновики и отменённые поручения исключены.</p>
      <div class="tr-scroll"><table><thead><tr><th>Ответственный</th><th>Всего</th><th>Просрочено сейчас</th><th>Принято</th><th>Сдано в срок</th><th>Переносы</th><th>Возвраты</th></tr></thead>
      <tbody>${rows.map(g=>`<tr><td>${e(g.name)}</td><td>${g.total}</td><td class="${g.late?'tr-late':''}">${g.late}</td><td>${g.done}</td><td>${g.done?g.onTime+' из '+g.done+' · '+Math.round(g.onTime*100/g.done)+'%':'—'}</td><td>${g.moves}</td><td>${g.returns}</td></tr>`).join('')}</tbody></table></div>
      ${rows.length?'':emptyList('Поручений пока нет')}<small>Своевременность определяется по последней отправке принятого отчёта и согласованному сроку. Время проверки не учитывается.</small></section>`;
  }

  function controls(t) {
    const owner=model.lead&&model.user===t.owner;
    const pending=t.extension;
    const due=field('Новый срок · МСК',`<input type="datetime-local" name="newDue" value="${pending?.due||''}">`);
    const children=model.tasks.filter(c=>c.parent===t.id);
    const relation=(id,title)=>{
      const other=model.tasks.find(c=>c.id===id);
      return other?link(open(other),title+' · '+other.number,'plain'):'';
    };
    let html=relation(t.parent,'Основное поручение')+relation(t.previous,'Предыдущее')+relation(t.following,'Следующее');
    if(t.cycle) html+=`<small>Повтор · ${cycles[t.cycle]}</small>`;
    if(t.transfers) html+=`<small>Первоначальный срок · ${date(t.originalDue)} · Переносов ${t.transfers}</small>`;
    if(pending) html+=`<article class="tr-card">${pendingTag(t)} <b>${date(pending.due)}</b><p>${e(pending.reason)}</p></article>`;
    if(children.length) html+=`<h3>Подзадачи · ${children.filter(closed).length} из ${children.length} закрыто</h3>`+
      children.map(c=>`<div>${link(open(c),c.number+' · '+c.title,'plain')} ${badge(c)}</div>`).join('');
    if(closed(t)) return html;
    if(owner&&working(t)&&!t.parent) html+=`<p>${link('tracker/child/'+t.id,'＋ Подзадача')}</p>`;
    if(!owner&&working(t)&&model.user===t.assignee&&!pending)
      html+=`<details><summary>Запросить перенос срока</summary>${due}${area('Причина переноса *','reason')}${button('requestDue','Отправить запрос','gold')}</details>`;
    if(owner) {
      const people=model.people.filter(p=>p.id&&p.id!==t.assignee&&p.id!==t.helper).map(p=>[p.id,p.name]);
      html+=`<details ${pending?'open':''}><summary>Управление поручением</summary>
        ${area(pending?'Комментарий · обязателен при отказе или смене ответственного':'Причина изменения','reason')}
        ${working(t)?due+'<div class="tr-actions">'+(pending?button('approveDue','Согласовать срок','mint')+button('rejectDue','Отклонить'):button('setDue','Изменить срок'))+'</div>'+
          select('Новый ответственный','newPerson',[['','Выберите сотрудника'],...people],'')+button('reassign','Переназначить'):''}
        <div class="tr-actions">${working(t)?button('pause','Приостановить'):t.state==='paused'?button('resume','Возобновить','mint'):''}
        ${t.cycle?button('stopCycle','Отключить повтор'):''}${button('cancel','Отменить поручение','tr-overdue')}</div></details>`;
    }
    return html;
  }

  function helperReports(t) {
    const reports=t.history.filter(h=>h.kind==='helper').reverse();
    const editable=t.helper===model.user&&working(t);
    if(!reports.length&&!editable) return '';
    return `<section class="tr-box"><h3>Отчёты соисполнителя</h3>
      ${editable?area('Что выполнено соисполнителем *','helperText')+file()+button('helperReport','Добавить отчёт','gold'):''}
      ${reports.map(h=>`<article class="tr-card"><b>${e(h.author)} · ${date(h.at)}</b><p>${e(h.text)}</p>${downloads(t,attachments(h))}</article>`).join('')}</section>`;
  }
  let model;
  function card(t) {
    const action = reviewing(t)?'Проверить отчёт':t.assignee===model.user && working(t)?
        (t.state==='assigned'?'Взять в работу':'Внести отчёт'):'Открыть';
    return `<article class="tr-card tr-task-card ${late(t)?'urgent':''}">
      <div class="tr-task-info"><b>${e(t.number)} · ${e(t.title)}</b> ${pendingTag(t)}
        <small>${e(model.lead?t.assigneeName:t.ownerName)} · ${deadline(t)}</small></div>
      <div class="tr-task-actions">${priority(t)}${badge(t)}
        ${link(open(t),action,action==='Открыть'?'':'gold')}</div></article>`;
  }

  function deskStats() {
    const all=model.tasks.filter(activeTask);
    const list=all.filter(t=>model.lead||mine(t)).sort(byTime);
    const urgent=list.filter(late), today=list.filter(t=>working(t)&&t.due.startsWith(dateKey()));
    const review=list.filter(t=>t.state==='review');
    const stats=[['Назначена',list.filter(t=>t.state==='assigned'),'assigned','assigned'],
      ['В работе',list.filter(t=>t.state==='work'),'work','work'],['На доработке',list.filter(t=>t.state==='returned'),'returned','returned'],['Просрочено',urgent,'tr-overdue','late'],
      ['Срок сегодня',today,'assigned','today'],['На проверке',review,'review','review'],
      ['Принято за месяц',model.tasks.filter(t=>t.state==='done'&&t.history.at(-1).at.startsWith(dateKey().slice(0,7))),'done','month']];
    return {list,urgent,today,review,stats};
  }

  function overviewTasks() {
    const {list,stats}=deskStats();
    const counters=stats.map(([label,rows,color,path])=>
      `<a class="tr-btn ${color}" href="#tracker/${path}">${label}<b>${rows.length}</b></a>`).join('');
    return {
      actions:`<div class="tr hd-task-actions">${link('tracker','Все задачи →')}${create()}</div>`,
      panel:()=>`<div class="tr hd-tasks"><div class="hd-pair">
        <div><strong>Контроль поручений</strong> · <a href="#desk/tasks">Открыто · ${list.length} →</a></div>
        ${inboxButton()}</div><div class="hd-statuses">${counters}</div></div>`
    };
  }

  function desk(full) {
    const {list,urgent,today,review,stats}=deskStats();
    const title=model.lead?'Контроль поручений':'Мои поручения';
    const summary=inboxButton()+stats.map(([label,rows,color,path])=>link('tracker/'+path,label+' · '+rows.length,color)).join('');
    if (!full) {
      const first=list.find(t=>t.extension&&working(t)&&t.owner===model.user)||review.find(reviewing)||urgent[0]||today[0]||list.find(working)||list[0];
      return `<div class="tr-box">${head(title,`<div class="tr-actions">${link('desk/tasks','Развернуть')}${link('tracker','Все задачи →')}${create()}</div>`)}
        <div class="tr-actions">${summary}</div>
        ${first ? card(first) : ''}</div>`;
    }
    const people=model.people.filter(p=>p.id).map(p=>{
      const counts=stats.filter(row=>row[3]!=='today').map(([,rows])=>rows.filter(t=>t.assignee===p.id).length);
      return `<tr><td>${link('tracker/person/'+p.id,p.name,'plain')}</td>${counts.map((n,i)=>`<td class="${i===3&&n?'tr-late':''}">${n||'—'}</td>`).join('')}</tr>`;
    }).join('');
    const focus=[...new Set([...urgent,...review.filter(reviewing),...today,...list])];
    return head(title,`<div class="tr-actions">${link('desk','← Рабочий стол')}${link('tracker','Все задачи')}${create()}</div>`)+
      `<div class="tr-stats">${summary}</div><div class="tr-grid">
      <section class="tr-box">${model.lead?'<h3>Поручения отдела</h3><div class="tr-scroll"><table><thead><tr><th>Сотрудник</th><th>Назначена</th><th>В работе</th><th>На доработке</th><th>Просрочено</th><th>На проверке</th><th>Принято за месяц</th></tr></thead><tbody>'+people+'</tbody></table></div>':list.map(card).join('')||emptyList('Поручений пока нет')}</section>
      <section class="tr-box"><h3>${model.lead?'Требуют внимания':'Мой день'}</h3>
      ${(model.lead?focus.slice(0,6):[...new Set([...urgent,...today])]).map(card).join('')||emptyList('Срочных дел нет')}
      ${link('desk','Операционный контроль →')}</section></div>`;
  }

  function calendar(rows) {
    const months=new Map();
    for(const t of rows) {
      const key=t.due.slice(0,7);
      if(!months.has(key)) months.set(key,[]);
      months.get(key).push(t);
    }
    return [...months].map(([key,items])=>{
      if(!key) return '<h3>Без срока</h3>'+items.map(card).join('');
      const [year,month]=key.split('-').map(Number);
      const first=new Date(year,month-1,1);
      const count=new Date(year,month,0).getDate();
      const offset=(first.getDay()+6)%7;
      const cells=Array.from({length:count},(_,i)=>{
        const date=key+'-'+String(i+1).padStart(2,'0');
        const tasks=items.filter(t=>t.due.startsWith(date)).map(t=>
          link(open(t),t.due.slice(11)+' · '+t.title,late(t)?'tr-overdue':t.state)).join('');
        return `<div class="${date===dateKey()?'current':''}"><b>${i+1}</b>${tasks}</div>`;
      });
      return '<h3>'+first.toLocaleDateString('ru-RU',{year:'numeric',month:'long'})+'</h3>'+
        '<div class="tr-scroll"><div class="tr-calendar">'+['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=>'<b>'+d+'</b>').join('')+
        '<span></span>'.repeat(offset)+cells.join('')+'</div></div>';
    }).join('');
  }

  function registry(root,tab,person) {
    const active=model.tasks.filter(activeTask);
    const groups={all:['Все задачи',active],mine:['Мои задачи',active.filter(mine)],
      owned:['Поставленные мной',active.filter(t=>t.owner===model.user)],
      review:['На проверке',active.filter(t=>t.state==='review')],
      draft:['Черновики',model.tasks.filter(t=>t.state==='draft')],
      template:['Шаблоны',model.tasks.filter(t=>t.state==='template')],
      archive:['Архив',model.tasks.filter(closed)]};
    const filters={assigned:t=>t.state===tab,work:t=>t.state===tab,returned:t=>t.state===tab,active:working,late,today:t=>working(t)&&t.due.startsWith(dateKey()),
      month:t=>t.state==='done'&&t.history.at(-1).at.startsWith(dateKey().slice(0,7))};
    const key=tab==='month'?'archive':Object.hasOwn(groups,tab)?tab:'all';
    const source=groups[key][1].filter(t=>!Object.hasOwn(filters,tab)||filters[tab](t));
    const tabs=Object.entries(groups).filter(([id])=>model.lead||!['owned','draft','template'].includes(id))
      .map(([id,[label,rows]])=>link('tracker/'+id,label+' · '+rows.length,key===id?'mint':'')).join('');
    const persons=new Map(source.filter(t=>t.assignee).map(t=>[t.assignee,t.assigneeName]));
    for(const p of model.people) if(p.id) persons.set(p.id,p.name);
    root.innerHTML=head('Задачи и поручения',`<div class="tr-actions">${inboxButton()}${link('tracker/metrics','Дисциплина')}${create()}</div>`)+`<div class="tr-actions">${tabs}</div>
      <section class="tr-box"><div class="tr-actions">
      <input type="search" aria-label="Поиск" placeholder="Номер, акт или название задачи">
      <select aria-label="Ответственный">${choices([['','Все сотрудники'],...persons],person)}</select>
      <select aria-label="Статус">${choices([['','Все статусы'],...Object.entries(model.states)],'')}</select>
      <input type="month" aria-label="Месяц срока" title="Месяц срока">
      ${button('reset','Сбросить')}${button('excel','↓ Excel')}</div>
      <div class="tr-actions">${['Реестр','Канбан-доска','Календарь'].map((title,i)=>button('mode'+i,title,i?'':'active')).join('')}
      <small></small></div><div class="tr-results"></div></section>`;
    const [q,staff,status,month]=root.querySelectorAll('input,select');
    let mode=0,rows=[];
    const renderRows=()=>{
      rows=source.filter(t=>(!staff.value||t.assignee===Number(staff.value))&&(!status.value||t.state===status.value)
        && t.due.startsWith(month.value)&&normalize([t.number,t.title,t.actNumber,t.assigneeName].join(' ')).includes(normalize(q.value))).sort(byTime);
      const note={...model.states,active:'Активные',late:'Просрочено',today:'Срок сегодня',month:'Принято за месяц'};
      root.querySelector('small').textContent=(Object.hasOwn(note,tab)?note[tab]+' · ':'')+'Найдено '+rows.length+' · сроки по Москве';
      const target=root.querySelector('.tr-results');
      if(!rows.length) {target.innerHTML=emptyList('Нет поручений по выбранным условиям');return;}
      if(mode===2) {target.innerHTML=calendar(rows);return;}
      if(mode===1) {
        const grouped=new Map();
        for(const t of rows) {
          const label=model.states[t.state];
          if(!grouped.has(label)) grouped.set(label,[]);
          grouped.get(label).push(t);
        }
        target.innerHTML='<div class="tr-board">'+[...grouped].map(([label,items])=>
          `<section><h3>${label} · ${items.length}</h3>${items.map(card).join('')}</section>`).join('')+'</div>';
        return;
      }
      target.innerHTML=`<div class="tr-scroll"><table><thead><tr><th>Номер</th><th>Поручение</th><th>Ответственный</th><th>Моя роль</th><th>Срок</th><th>Выполнено</th><th>Статус</th><th></th></tr></thead><tbody>${rows.map(t=>
        `<tr><td>${link(open(t),t.number,'plain')}</td><td><strong>${e(t.title)}</strong><small>${t.parent?'Подзадача · ':''}${priority(t)} ${e(t.actNumber)}</small></td>
        <td>${e(t.assigneeName||'—')}</td>
        <td><div class="tr-roles">${roleTags(t,model.user)||'—'}</div></td><td>${deadline(t)}</td><td>${meter(t)}${t.checklist?.length?`<small>☑ ${t.completed.length} из ${t.checklist.length}</small>`:''}</td><td>${badge(t)} ${pendingTag(t)}</td><td>${link(open(t),'Открыть →','plain')}</td></tr>`).join('')}</tbody></table></div>`;
    };
    root.oninput=()=>{renderRows();tick(root);};
    root.onclick=async ev=>{
      const action=ev.target.dataset.tr;
      if(action==='reset'){location.hash='tracker/all';[q,staff,status,month].forEach(f=>f.value='');renderRows();tick(root);}
      if(action?.startsWith('mode')){
        mode=Number(action.slice(-1));
        root.querySelectorAll('[data-tr^=mode]').forEach((b,i)=>b.classList.toggle('active',i===mode));
        renderRows();tick(root);
      }
      if(action==='excel') {
        try {
          const response=await postJSON('tracker/export',rows.map(t=>t.id));
          await downloadFile(response,'Поручения.xlsx');
        } catch(err){notify(err.message,true);}
      }
    };
    renderRows();
  }
  const field=(title,html)=>`<label>${title}${html}</label>`;
  const area=(title,key,text='')=>field(title,`<textarea name="${key}" maxlength="5000" rows="4">${e(text)}</textarea>`);
  const file=()=>field('Вложения · PDF, Word, Excel, JPG, PNG · до 10 файлов по 15 МБ, всего до 20 МБ',
    '<input type="file" multiple name="attachment" accept=".doc,.docx,.xls,.xlsx,.pdf,.png,.jpeg,.jpg"><small class="tr-selected"></small>');
  const select=(title,key,items,current)=>field(title,`<select name="${key}">${choices(items,current)}</select>`);
  const attachments=h=>h.files||(h.file?[h]:[]);
  const downloads=(t,files)=>files.map(f=>
    `<a class="tr-btn" href="/api/tracker/${t.id}/${f.file}" download="${e(f.filename)}">↓ ${e(f.filename)}</a>`).join('');
  function materials(t) {
    const source=[], results=[];
    for(const event of t.history) {
      // Among events with files, only progress saves and submissions carry progress, including 0%.
      if(event.kind==='helper') continue;
      const group=event.progress==null?source:results;
      group.push(...attachments(event));
    }
    const section=(title,files,role)=>files.length?
      `<section class="tr-materials ${role}"><h4>${title} · ${files.length}</h4>
        <div class="tr-actions">${downloads(t,files)}</div></section>`:'';
    return section('Материалы постановщика',source,'tr-source')+
           section('Материалы исполнителя',results,'tr-results-files');
  }
  function timeline(t) {
    let previous=new Set();
    function changes(h) {
      if(!h.completed) return '';
      const current=new Set(h.completed);
      const rows=t.checklist.map((text,i)=>{
        if(previous.has(i)===current.has(i)) return '';
        return `<small>${current.has(i)?'☑ Отмечено':'☐ Снята отметка'} · ${i+1}. ${e(text)}</small>`;
      });
      previous=current;
      return rows.join('');
    }
    return '<h3>История</h3>'+t.history.filter(h=>h.kind!=='comment').map(h=>`<div class="tr-event">
      <b>${e(h.label)}${h.progress!=null?' · '+h.progress+'%':''}</b><small>${date(h.at)} · ${e(h.author)}</small>
      ${h.completed?`<small>Чек-лист · ${h.completed.length} из ${t.checklist.length}</small>`:''}
      ${changes(h)}
      ${h.text?'<p>'+e(h.text)+'</p>':''}${downloads(t,attachments(h))}</div>`).reverse().join('');
  }
  const messages=(t,items)=>items.slice().reverse().map(h=>`<div class="tr-event">
    <div class="tr-roles"><b>${e(h.author)}</b>${roleTags(t,h.actor)}</div><small>${date(h.at)} · МСК</small><p>${e(h.text)}</p></div>`).join('')||'<small>Комментариев пока нет</small>';
  function discussion(t) {
    const comments=t.history.filter(h=>h.kind==='comment');
    const write=!closed(t)&&(mine(t)||t.owner===model.user);
    if(!write&&!comments.length) return '';
    return `<section class="tr-box tr-discussion"><h3>Обсуждение</h3>
      ${write?area('Комментарий участника','message')+button('comment','Отправить комментарий'):''}
      <div class="tr-messages" aria-live="polite">${messages(t,comments)}</div></section>`;
  }
  function checklist(t,editable) {
    if(!t.checklist?.length) return '';
    const checked=new Set(t.completed);
    return `<section class="tr-checklist">
      <div class="tr-line"><b>Чек-лист</b><span aria-live="polite">Выполнено <strong>${checked.size}</strong> из ${t.checklist.length}</span></div>
      ${t.checklist.map((text,i)=>`<label><input type="checkbox" data-item="${i}" ${checked.has(i)?'checked':''} ${editable?'':'disabled'}><span>${e(text)}</span></label>`).join('')}
      ${editable?'<small>Отметки сохраняются вместе с прогрессом или отчётом.</small>':''}
    </section>`;
  }
  function editor(t) {
    const people=model.people.map(p=>[p.id||'',p.name+' · '+p.position+(p.id?'':' · проверьте учётную запись'),!p.id]);
    const template=t.state==='template';
    return head(template?'Шаблон поручения':t.parent?'Новая подзадача':'Новое поручение',link('tracker','← Реестр'))+`<div class="tr-grid">
      <section class="tr-box"><h3>Содержание поручения</h3>
      ${field('Название *',`<input name="title" maxlength="180" value="${e(t.title)}" placeholder="Что нужно сделать?">`)}
      ${area('Описание','body',t.body)}${area('Ожидаемый результат *','expected',t.expected)}
      ${area('Чек-лист · необязательно, каждый пункт с новой строки','checklist',t.checklist?.join('\n'))}
      <div class="tr-actions">${select('Категория','category',['Общее поручение','Анализ несоответствий','Проверка','Документация','Отчётность'].map(v=>[v,v]),t.category)}
      ${select('Приоритет','priority',['Обычный','Высокий','Срочный'].map(v=>[v,v]),t.priority)}</div>${template?'':file()}</section>
      <section class="tr-box"><h3>Участники и срок</h3><small>Постановщик</small><strong>${e(data.user.name)}</strong>
      ${select('Ответственный *','assignee',[['','Выберите сотрудника'],...people],t.assignee)}
      ${select('Соисполнитель · отчёты и обсуждение','helper',[['','Без соисполнителя'],...people],t.helper)}
      ${template?'':field('Срок исполнения * · МСК',`<input type="datetime-local" name="due" value="${e(t.due)}">`)}
      ${t.parent?`<input type="hidden" name="parent" value="${t.parent}">`:select('Повтор после приёмки','cycle',Object.entries(cycles),t.cycle)}
      ${select('Связанный документ','act',[['','Без привязки'],...model.acts.map(a=>[a.id,'Акт '+a.number])],t.act)}
      ${!t.parent?'<small>Шаблон сохраняет содержание и участников без срока и файлов. Новое повторное поручение создаётся после приёмки.</small>':''}
      ${t.id?timeline(t):''}</section></div>
      <div class="tr-line">${link('tracker','Отмена')}<div class="tr-actions">${!t.parent&&(!t.id||template)?button('template',template?'Сохранить шаблон':'Сохранить как шаблон'):''}
      ${template?link('tracker/use/'+t.id,'Создать по шаблону →','gold'):(t.parent?'':button('save','Сохранить черновик'))+button('assign','Поставить задачу →','gold')}</div></div>`;
  }
  function detail(t) {
    const start=t.state==='assigned'&&t.assignee===model.user;
    const work=['work','returned'].includes(t.state)&&t.assignee===model.user;
    const lastReturn=[...t.history].reverse().find(h=>h.label==='Возвращено на доработку');
    const order=['assigned','work','returned','review','done'].filter(s=>(s!=='returned'||lastReturn||t.state==='returned'));
    const pos=order.indexOf(t.state);
    const steps=order.map((s,i)=>`<span class="tr-tag ${i<pos?'done':i===pos?t.state:''}">${i<pos?'✓':i+1} ${model.states[s]}</span>`).join('');
    return head(e(t.number)+' · '+e(t.title),link('tracker','← Реестр'))+
      `<div class="tr-steps">${pos<0?badge(t):steps}</div><div class="tr-grid"><div><section class="tr-box">
      <h3>${t.state==='assigned'?'Содержание поручения':work?'Отчёт о выполнении':reviewing(t)?'Проверка отчёта':'Результат выполнения'}</h3>
      <p>${e(t.body)}</p><small>Ожидаемый результат</small><p>${e(t.expected)}</p>
      ${t.extension&&work?'<small>Отправка отчёта закроет запрос переноса без изменения срока.</small>':''}
      ${lastReturn&&working(t)?'<div class="tr-card urgent"><b>Замечания к отчёту</b><p>'+e(lastReturn.text)+'</p></div>':''}
      ${materials(t)}${checklist(t,work)}
      ${start?(t.checklist?.length?'<small>Чтобы отмечать пункты, возьмите задачу в работу.</small>':'')+button('start','Взять в работу','gold'):work?
        area('Что выполнено *','report',t.report)+(t.checklist?.length?`<div class="tr-auto" aria-live="polite">${autoProgress(t,t.completed.length)}</div>`:slider(t))+file()+
        `<div class="tr-actions">${button('progress','Сохранить прогресс')}${button('submit',t.state==='returned'?'Повторно направить на проверку →':'Направить на проверку →','gold')}</div>`:
        t.state==='assigned'?'<small>Ожидает принятия в работу</small>':
        '<small>Отчёт исполнителя</small><p>'+e(t.report||'Отчёт пока не представлен')+'</p>'+meter(t)}
      ${reviewing(t)?area('Комментарий · обязателен при возврате','comment')+
        '<div class="tr-line">'+button('return','← Вернуть на доработку')+button('accept','Принять и закрыть ✓','mint')+'</div>':''}
      </section>${helperReports(t)}${discussion(t)}</div><section class="tr-box"><h3>Карточка поручения</h3>
      <small>Постановщик</small>${e(t.ownerName)}<small>Ответственный</small>${e(t.assigneeName)}
      ${t.helper?'<small>Соисполнитель</small>'+e(t.helperName):''}
      <small>Срок · МСК</small>${deadline(t)}<small>Категория и приоритет</small>${e(t.category)} ${priority(t)}
      ${t.act?'<p>'+link('controlActs/'+t.act,'Акт '+t.actNumber+' ↗')+'</p>':''}
      ${controls(t)}${timeline(t)}</section></div>`;
  }

  async function encodeFiles(files) {
    if(files.length>10) throw Error('Выберите до 10 файлов');
    if(files.some(f=>!f.size||f.size>15*1024**2)) throw Error('Файлы должны быть непустыми и не больше 15 МБ каждый');
    if(files.reduce((sum,f)=>sum+f.size,0)>20*1024**2) throw Error('Общий размер вложений превышает 20 МБ');
    return Promise.all(files.map(f=>new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve({filename:f.name,file:reader.result.split(',')[1]});
      reader.onerror=()=>reject(Error('Не удалось прочитать файл'));
      reader.readAsDataURL(f);
    })));
  }

  async function send(root,t,action) {
    const form=root.querySelector('form');
    if(action==='cancel'&&!confirm('Отменить поручение и перенести его в архив?')) return;
    if (!form.reportValidity()||form.dataset.busy) return;
    const payload={user:model.user,id:t.id,version:t.version,action};
    const message=form.elements.message;
    if(action==='comment') payload.comment=message.value;
    else {
      const managing=['requestDue','approveDue','rejectDue','setDue','reassign','pause','resume','cancel','stopCycle'].includes(action);
      if(managing && form.dataset.reportDirty && !confirm('Несохранённые изменения отчёта будут потеряны. Продолжить?')) return;
      if(message?.value.trim()) return notify('Отправьте комментарий или очистите его перед продолжением',true);
      const fields=new FormData(form);
      fields.delete('attachment');
      fields.delete('message');
      Object.assign(payload,Object.fromEntries(fields));
      if(t.checklist?.length && ['progress','submit'].includes(action)) {
        payload.completed=[...form.querySelectorAll('[data-item]:checked')].map(box=>Number(box.dataset.item));
        if(action==='submit' && payload.completed.length!==t.checklist.length) {
          form.querySelector('[data-item]:not(:checked)').focus();
          return notify('Выполните все пункты чек-листа',true);
        }
      }
    }
    form.dataset.busy='1';
    form.querySelectorAll('button').forEach(b=>b.disabled=true);
    try {
      if(['save','assign','template','helperReport','submit','progress'].includes(action)&&form.elements.attachment) payload.files=await encodeFiles([...form.elements.attachment.files]);
      const result=await (await postJSON('tracker',payload)).json();
      if(action==='comment') {
        root.querySelector('.tr-messages').innerHTML=messages(t,result.comments);
        if(message.value===payload.comment) message.value='';
        return;
      }
      notify(({progress:'Прогресс сохранён',assign:'Поручение назначено',submit:'Отчёт направлен на проверку',accept:'Результат принят, задача закрыта',return:'Задача возвращена на доработку'})[action]||'Сохранено');
      if(!root.isConnected) return;
      DeskCenter.sync();
      const hash='#tracker/'+result.id;
      if(location.hash===hash) await mount(false);
      else location.hash=hash;
    } catch(err){notify(err.message,true);}
    finally {
      delete form.dataset.busy;
      form.querySelectorAll('button').forEach(b=>b.disabled=false);
    }
  }

  async function mount(isDesk) {
    const full=location.hash==='#desk/tasks';
    const overview=isDesk&&!full && $('#head-summary');
    const root=overview || document.createElement('div');
    if(!overview){
      root.className='tr';
      const target=isDesk&&!full?$('#tracker-desk'):$('#main');
      target.replaceChildren(root);
    }
    if(!enabled()) {root.textContent='Раздел доступен сотрудникам ОТК после входа в систему.';return;}
    if(!overview) root.textContent='Загрузка поручений…';
    try {
      const current=await (await request('tracker')).json();
      if(!root.isConnected || current.user!==data.user.id) return;
      model=current;
      model.loaded=performance.now();
      if(isDesk) {
        const refresh=setInterval(()=>{
          if(!root.isConnected) {clearInterval(refresh);return;}
          if(!document.hidden&&!root.matches(':focus-within')&&!root.matches(':hover')) {
            clearInterval(refresh);
            mount(true);
          }
        },60000);
        if(overview) return renderHeadSummary(current,overviewTasks());
        root.innerHTML=desk(full);
        root.querySelector('.tr-actions')?.insertAdjacentHTML('afterbegin',button('refresh','Обновить'));
        trackTime(root);
        root.onclick=ev=>{if(ev.target.dataset.tr==='refresh') mount(true);};
        return;
      }
      const [,tab,person]=location.hash.split('/');
      if(tab==='metrics'){root.innerHTML=analytics();return;}
      if(tab==='alerts'){
        history.replaceState(null,'','#tracker');
        registry(root,'all');
        trackTime(root);
        document.getElementById('dc-bell').click();
        return;
      }
      if(['new','use','child'].includes(tab)||/^\d+$/.test(tab)){
        let t=tab==='new'&&model.lead?{state:'draft'}:model.tasks.find(a=>a.id===Number(tab));
        if(tab==='new'&&model.lead&&model.people.some(p=>p.id===Number(person))) t.assignee=Number(person);
        const source=model.tasks.find(a=>a.id===Number(person));
        if(tab==='use'&&source?.state==='template'&&model.lead)
          t={...source,id:undefined,version:undefined,state:'draft',due:''};
        if(tab==='child'&&source?.owner===model.user&&working(source)&&!source.parent)
          t={state:'draft',parent:source.id,due:source.due,act:source.act};
        if(!t){root.innerHTML=emptyList('Поручение недоступно')+link('tracker','← Реестр');return;}
        root.innerHTML='<form>'+(['draft','template'].includes(t.state)?editor(t):detail(t))+'</form>';
        if(person==='manage'&&t.owner===model.user&&root.querySelector('details')){
          root.querySelector('details').open=true;
          root.querySelector('[name=newPerson]')?.focus();
        }
        root.oninput=ev=>{
          const input=ev.target;
          if(input.matches('[data-item],[name=report],[name=progress],[name=attachment],[name=comment],[name=helperText]'))
            input.form.dataset.reportDirty='1';
          if(input.matches('[data-item]')) {
            const list=input.closest('.tr-checklist');
            const done=list.querySelectorAll(':checked').length;
            list.querySelector('strong').textContent=done;
            root.querySelector('.tr-auto').innerHTML=autoProgress(t,done);
          }
          if(input.name==='progress') {
            const scale=input.closest('.tr-scale');
            scale.style.setProperty('--pct',input.value+'%');
            scale.style.setProperty('--shade',shade(Number(input.value)));
            scale.querySelector('strong').textContent=input.value+'%';
          }
          if(input.name==='attachment') root.querySelector('.tr-selected').textContent=[...input.files].map(f=>f.name).join(' · ');
        };
        root.onclick=ev=>{if(ev.target.dataset.tr) send(root,t,ev.target.dataset.tr);};
      } else registry(root,tab,person);
      trackTime(root);
    } catch(err){
      root.textContent=err.message;
      if(root.isConnected && overview){
        renderHeadSummary({user:data.user.id,tasks:[],serverTime:Date.parse(controlData.server_time),unavailable:true});
      }
    }
  }
  return {mount,enabled};
})();
