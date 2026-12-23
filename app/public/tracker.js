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
  const badge = t => `<span class="tr-tag ${t.state}">${model.states[t.state]}</span>`;
  const deadline = t => `<span class="${late(t)?'tr-late':''}">${late(t)?'Просрочено · ':''}${date(t.due)}</span>`;
  const meter = t => `<div class="tr-meter"><progress value="${t.progress}" max="100"></progress>${t.progress}%</div>`;
  const open = t => 'tracker/'+t.id;
  const create = () => model.lead ? link('tracker/new','＋ Создать задачу','gold') : '';
  const emptyList = text => `<p class="tr-empty">${text}</p>`;
  const head = (title,actions='') => `<div class="tr-line"><h2>${title}</h2>${actions}</div>`;
  const choices = (arr,current) => arr.map(([id,text,disabled])=>
    `<option value="${e(id)}" ${String(id)===String(current)?'selected':''} ${disabled?'disabled':''}>${e(text)}</option>`).join('');
  let model;
  function card(t) {
    const action = reviewing(t)?'Проверить отчёт':t.assignee===model.user && working(t)?
        (t.state==='assigned'?'Взять в работу':'Внести отчёт'):'Открыть';
    return `<article class="tr-card ${late(t)?'urgent':''}">
      <div class="tr-line"><b>${e(t.number)} · ${e(t.title)}</b>${badge(t)}</div>
      <div class="tr-line"><small>${e(model.lead?t.assigneeName:t.ownerName)} · ${deadline(t)}</small>
      ${link(open(t),action,action==='Открыть'?'':'gold')}</div></article>`;
  }

  function desk(full) {
    const all=model.tasks.filter(t=>!['done','draft'].includes(t.state));
    const list=all.filter(t=>model.lead||mine(t)).sort(byTime);
    const urgent=list.filter(late), today=list.filter(t=>working(t)&&t.due.startsWith(dateKey()));
    const review=list.filter(t=>t.state==='review');
    const title=model.lead?'Контроль поручений':'Мои поручения';
    const stats=[['В работе',list.filter(working),'work','active'],['Просрочено',urgent,'returned','late'],
      ['Срок сегодня',today,'assigned','today'],['На проверке',review,'review','review'],
      ['Принято за месяц',model.tasks.filter(t=>t.state==='done'&&t.history.at(-1).at.startsWith(dateKey().slice(0,7))),'done','month']];
    const summary=stats.map(([label,rows,color,path])=>link('tracker/'+path,label+' · '+rows.length,color)).join('');
    if (!full) {
      const first=review.find(reviewing)||urgent[0]||today[0]||list.find(working)||list[0];
      return `<div class="tr-box">${head(title,`<div class="tr-actions">${link('desk/tasks','Развернуть')}${link('tracker','Все задачи →')}${create()}</div>`)}
        <div class="tr-actions">${summary}</div>
        ${first ? card(first) : ''}</div>`;
    }
    const people=model.people.filter(p=>p.id).map(p=>{
      const counts=stats.filter((_,i)=>i!==2).map(([,rows])=>rows.filter(t=>t.assignee===p.id).length);
      return `<tr><td>${link('tracker/person/'+p.id,p.name,'plain')}</td>${counts.map((n,i)=>`<td class="${i===1&&n?'tr-late':''}">${n||'—'}</td>`).join('')}</tr>`;
    }).join('');
    const focus=[...new Set([...urgent,...review.filter(reviewing),...today,...list])];
    return head(title,`<div class="tr-actions">${link('desk','← Рабочий стол')}${link('tracker','Все задачи')}${create()}</div>`)+
      `<div class="tr-stats">${summary}</div><div class="tr-grid">
      <section class="tr-box">${model.lead?'<h3>Поручения отдела</h3><div class="tr-scroll"><table><thead><tr><th>Сотрудник</th><th>В работе</th><th>Просрочено</th><th>На проверке</th><th>Принято за месяц</th></tr></thead><tbody>'+people+'</tbody></table></div>':list.map(card).join('')||emptyList('Поручений пока нет')}</section>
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
          link(open(t),t.due.slice(11)+' · '+t.title,late(t)?'returned':t.state)).join('');
        return `<div class="${date===dateKey()?'current':''}"><b>${i+1}</b>${tasks}</div>`;
      });
      return '<h3>'+first.toLocaleDateString('ru-RU',{year:'numeric',month:'long'})+'</h3>'+
        '<div class="tr-scroll"><div class="tr-calendar">'+['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=>'<b>'+d+'</b>').join('')+
        '<span></span>'.repeat(offset)+cells.join('')+'</div></div>';
    }).join('');
  }

  function registry(root,tab,person) {
    const active=model.tasks.filter(t=>!['done','draft'].includes(t.state));
    const groups={all:['Все задачи',active],mine:['Мои задачи',active.filter(mine)],
      owned:['Поставленные мной',active.filter(t=>t.owner===model.user)],
      review:['На проверке',active.filter(t=>t.state==='review')],
      draft:['Черновики',model.tasks.filter(t=>t.state==='draft')],
      archive:['Архив',model.tasks.filter(t=>t.state==='done')]};
    const filters={active:working,late,today:t=>working(t)&&t.due.startsWith(dateKey()),
      month:t=>t.history.at(-1).at.startsWith(dateKey().slice(0,7))};
    const key=tab==='month'?'archive':Object.hasOwn(groups,tab)?tab:'all';
    const source=groups[key][1].filter(t=>!Object.hasOwn(filters,tab)||filters[tab](t));
    const tabs=Object.entries(groups).filter(([id])=>model.lead||!['owned','draft'].includes(id))
      .map(([id,[label,rows]])=>link('tracker/'+id,label+' · '+rows.length,key===id?'mint':'')).join('');
    const persons=new Map(source.filter(t=>t.assignee).map(t=>[t.assignee,t.assigneeName]));
    for(const p of model.people) if(p.id) persons.set(p.id,p.name);
    root.innerHTML=head('Задачи и поручения',create())+`<div class="tr-actions">${tabs}</div>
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
      const note={active:'В работе',late:'Просрочено',today:'Срок сегодня',month:'Принято за месяц'};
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
      target.innerHTML=`<div class="tr-scroll"><table><thead><tr><th>Номер</th><th>Поручение</th><th>Ответственный</th><th>Срок</th><th>Выполнено</th><th>Статус</th><th></th></tr></thead><tbody>${rows.map(t=>
        `<tr><td>${link(open(t),t.number,'plain')}</td><td><strong>${e(t.title)}</strong><small>${e([t.actNumber,t.priority].filter(Boolean).join(' · '))}</small></td>
        <td>${e(t.assigneeName||'—')}</td><td>${deadline(t)}</td><td>${meter(t)}</td><td>${badge(t)}</td><td>${link(open(t),'Открыть →','plain')}</td></tr>`).join('')}</tbody></table></div>`;
    };
    root.oninput=renderRows;
    root.onclick=async ev=>{
      const action=ev.target.dataset.tr;
      if(action==='reset'){location.hash='tracker/all';[q,staff,status,month].forEach(f=>f.value='');renderRows();}
      if(action?.startsWith('mode')){
        mode=Number(action.slice(-1));
        root.querySelectorAll('[data-tr^=mode]').forEach((b,i)=>b.classList.toggle('active',i===mode));
        renderRows();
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
  const file=()=>field('Прикрепить файл · PDF, Word, Excel, JPG, PNG до 15 МБ',
    '<input type="file" name="attachment" accept=".doc,.docx,.xls,.xlsx,.pdf,.png,.jpeg,.jpg">');
  const select=(title,key,items,current)=>field(title,`<select name="${key}">${choices(items,current)}</select>`);
  function timeline(t) {
    return '<h3>История</h3>'+[...(t.history||[])].reverse().map(h=>`<div class="tr-event">
      <b>${e(h.label)}${h.progress!=null?' · '+h.progress+'%':''}</b><small>${date(h.at)} · ${e(h.author)}</small>
      ${h.text?'<p>'+e(h.text)+'</p>':''}${h.file?`<a href="/api/tracker/${t.id}/${h.file}" download="${e(h.filename)}">↓ ${e(h.filename)}</a>`:''}</div>`).join('');
  }
  function editor(t) {
    const people=model.people.map(p=>[p.id||'',p.name+' · '+p.position+(p.id?'':' · проверьте учётную запись'),!p.id]);
    return head('Новое поручение',link('tracker','← Реестр'))+`<div class="tr-grid">
      <section class="tr-box"><h3>Содержание поручения</h3>
      ${field('Название *',`<input name="title" maxlength="180" value="${e(t.title)}" placeholder="Что нужно сделать?">`)}
      ${area('Описание','body',t.body)}${area('Ожидаемый результат *','expected',t.expected)}
      <div class="tr-actions">${select('Категория','category',['Общее поручение','Анализ несоответствий','Проверка','Документация','Отчётность'].map(v=>[v,v]),t.category)}
      ${select('Приоритет','priority',['Обычный','Высокий','Срочный'].map(v=>[v,v]),t.priority)}</div>${file()}</section>
      <section class="tr-box"><h3>Участники и срок</h3><small>Постановщик</small><strong>${e(data.user.name)}</strong>
      ${select('Ответственный *','assignee',[['','Выберите сотрудника'],...people],t.assignee)}
      ${select('Соисполнитель · доступ к просмотру','helper',[['','Без соисполнителя'],...people],t.helper)}
      ${field('Срок исполнения * · МСК',`<input type="datetime-local" name="due" value="${e(t.due)}">`)}
      ${select('Связанный документ','act',[['','Без привязки'],...model.acts.map(a=>[a.id,'Акт '+a.number])],t.act)}
      ${t.id?timeline(t):''}</section></div>
      <div class="tr-line">${link('tracker','Отмена')}<div class="tr-actions">${button('save','Сохранить черновик')}${button('assign','Поставить задачу →','gold')}</div></div>`;
  }
  function detail(t) {
    const work=working(t)&&t.assignee===model.user;
    const files=t.history.filter(h=>h.file).map(h=>`<a class="tr-btn" href="/api/tracker/${t.id}/${h.file}" download="${e(h.filename)}">↓ ${e(h.filename)}</a>`).join('');
    const lastReturn=[...t.history].reverse().find(h=>h.label==='Возвращено на доработку');
    const order=['assigned','work','review','done'];
    const pos=order.indexOf(t.state==='returned'?'work':t.state);
    const steps=order.map((s,i)=>`<span class="tr-tag ${i<pos?'done':i===pos?t.state:''}">${i<pos?'✓':i+1} ${model.states[i===pos?t.state:s]}</span>`).join('');
    return head(e(t.number)+' · '+e(t.title),link('tracker','← Реестр'))+
      `<div class="tr-steps">${steps}</div><div class="tr-grid"><section class="tr-box">
      <h3>${work?'Отчёт о выполнении':reviewing(t)?'Проверка отчёта':'Результат выполнения'}</h3>
      <p>${e(t.body)}</p><small>Ожидаемый результат</small><p>${e(t.expected)}</p>
      ${lastReturn&&working(t)?'<div class="tr-card urgent"><b>Замечания к отчёту</b><p>'+e(lastReturn.text)+'</p></div>':''}
      ${files?'<div class="tr-actions">'+files+'</div>':''}
      ${work?area('Что выполнено *','report',t.report)+
        field('Готовность, %',`<input type="number" min="0" max="100" name="progress" value="${t.progress}">`)+file()+
        `<div class="tr-actions">${t.state!=='work'?button('start','Взять в работу'):''}${button('progress','Сохранить черновик')}${button('submit','Направить на проверку →','gold')}</div>`:
        '<small>Отчёт исполнителя</small><p>'+e(t.report||'Отчёт пока не представлен')+'</p>'+meter(t)}
      ${reviewing(t)?area('Комментарий · обязателен при возврате','comment')+
        '<div class="tr-line">'+button('return','← Вернуть на доработку')+button('accept','Принять и закрыть ✓','mint')+'</div>':''}
      </section><section class="tr-box"><h3>Карточка поручения</h3>
      <small>Постановщик</small>${e(t.ownerName)}<small>Ответственный</small>${e(t.assigneeName)}
      ${t.helper?'<small>Соисполнитель</small>'+e(t.helperName):''}
      <small>Срок · МСК</small>${deadline(t)}<small>Категория и приоритет</small>${e(t.category)} · ${e(t.priority)}
      ${t.act?'<p>'+link('controlActs/'+t.act,'Акт '+t.actNumber+' ↗')+'</p>':''}
      ${timeline(t)}</section></div>`;
  }

  async function send(root,t,action) {
    const form=root.querySelector('form');
    if (!form.reportValidity()||form.dataset.busy) return;
    const payload={...Object.fromEntries(new FormData(form)),user:model.user,id:t.id,version:t.version,action};
    const upload=payload.attachment;
    delete payload.attachment;
    if(action==='start' && (payload.report!==t.report || Number(payload.progress)!==t.progress || upload?.name)) payload.action='progress';
    form.dataset.busy='1';
    form.querySelectorAll('button').forEach(b=>b.disabled=true);
    try {
      if(upload?.name) {
        if(upload.size>15*1024**2) throw Error('Размер файла превышает 15 МБ');
        payload.filename=upload.name;
        payload.file=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result.split(',')[1]);
          reader.onerror=()=>reject(Error('Не удалось прочитать файл'));
          reader.readAsDataURL(upload);
        });
      }
      const result=await (await postJSON('tracker',payload)).json();
      notify(({assign:'Поручение назначено',submit:'Отчёт направлен на проверку',accept:'Результат принят, задача закрыта',return:'Задача возвращена на доработку'})[action]||'Сохранено');
      if(!root.isConnected) return;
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
    const target=isDesk&&!full?$('#tracker-desk'):$('#main');
    const root=document.createElement('div');
    root.className='tr';
    target.replaceChildren(root);
    if(!enabled()) {root.textContent='Раздел доступен сотрудникам ОТК после входа в систему.';return;}
    root.textContent='Загрузка поручений…';
    try {
      const current=await (await request('tracker')).json();
      if(!root.isConnected || current.user!==data.user.id) return;
      model=current;
      if(isDesk) {
        root.innerHTML=desk(full);
        root.querySelector('.tr-actions')?.insertAdjacentHTML('afterbegin',button('refresh','Обновить'));
        root.onclick=ev=>{if(ev.target.dataset.tr==='refresh') mount(true);};
        return;
      }
      const [,tab,person]=location.hash.split('/');
      if(tab==='new'||/^\d+$/.test(tab)){
        const t=tab==='new'&&model.lead?{state:'draft'}:model.tasks.find(a=>a.id===Number(tab));
        if(!t){root.innerHTML=emptyList('Поручение недоступно')+link('tracker','← Реестр');return;}
        root.innerHTML='<form>'+(t.state==='draft'?editor(t):detail(t))+'</form>';
        root.onclick=ev=>{if(ev.target.dataset.tr) send(root,t,ev.target.dataset.tr);};
      } else registry(root,tab,person);
    } catch(err){root.textContent=err.message;}
  }
  return {mount,enabled};
})();
