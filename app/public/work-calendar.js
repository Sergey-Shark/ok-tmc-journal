'use strict';
const WorkCalendar=(()=>{
  const kinds=['Поручения','Заявки','Задания ОТК','Акты','Мероприятия','Повторный контроль','Проверки отчётов'];
  const colors=['#bdb3ff','#83bfff','#76dfb8','#ffac75','#ffda7c','#6edbe9','#eda5dd','#ff9197'];
  const weekdays=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
  const unassigned='Без персонального назначения';
  const date=s=>new Date(s+'T00:00:00Z');
  const iso=d=>d.toISOString().slice(0,10);
  const shift=(s,n)=>iso(new Date(+date(s)+n*86400000));
  const weekday=s=>(date(s).getUTCDay()+6)%7;
  const format=(s,opts)=>date(s).toLocaleDateString('ru-RU',{timeZone:'UTC',...opts});
  const long=s=>format(s,{day:'numeric',month:'long',year:'numeric'});
  function month(s,n){
    const d=date(s);
    return iso(new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+n,1)));
  }
  const dot=(i,text)=>'<span class="wc-tag" style="--c:'+colors[i]+'"><i></i>'+text+'</span>';
  const option=(id,name,v)=>'<option value="'+id+'" '+(String(id)===v?'selected':'')+'>'+escape(name)+'</option>';
  const button=(key,label,on=false)=>'<button type="button" data-cal="'+key+'" class="'+(on?'wc-active':'')+'">'+label+'</button>';
  let state,root,dialog,anchor,selected,mode,person,kind,late,undated;
  function reset(){
    dialog?.close();
    state=root=dialog=anchor=null;
    mode=1;
    selected=person=kind='';
    late=undated=false;
  }
  function update(next){
    const host=document.getElementById('otk-calendar');
    if(!host) return;
    if(state?.user!==next.user) reset();
    if(root!==host){
      root=host;
      root.innerHTML='<div class="wc"></div><dialog class="wc" aria-label="Календарь работ ОТК"></dialog>';
      dialog=root.querySelector('dialog');
      dialog.onclose=()=>{if(host===root){mode=1;selected='';render();}};
      root.onclick=click;
      root.onchange=event=>{
        if(event.target.matches('[data-person-filter]')) person=event.target.value;
        else if(event.target.matches('[data-kind-filter]')) kind=event.target.value;
        else return;
        refresh();
      };
      mode=1;
    }
    state=next;
    render();
  }
  function refresh(){selected='';render();}
  function click(event){
    if(event.target.closest('a')){dialog.close();return;}
    const b=event.target.closest('button');
    if(!b) return;
    const {cal,key}=b.dataset;
    if(key){
      selected=selected===key?'':key;
      render();
      if(selected) root.querySelector(dialog.open?'dialog .wc-detail':'.wc-detail')?.scrollIntoView({block:'nearest'});
      return;
    }
    if(cal==='expand'){
      if(dialog.open) return dialog.close();
      dialog.innerHTML='';
      dialog.showModal();
    }else if(cal==='today'){anchor=null;undated=false;}
    else if(cal==='reset'){person=kind='';late=undated=false;}
    else if(cal==='late'){late=!late;undated=false;}
    else if(cal==='undated'){undated=!undated;late=false;}
    else if(cal==='prev'||cal==='next'){
      const n=cal==='prev'?-1:1,base=anchor||state.now.slice(0,10);
      anchor=mode===2?month(base,n):shift(base,mode?7*n:n);
      undated=false;
    }else if(cal.startsWith('mode')){
      if(selected) anchor=selected.split(':')[0];
      mode=Number(cal.slice(-1));undated=false;
    }
    refresh();
  }
  function render(){
    const full=dialog.open,box=full?dialog:root.firstElementChild;
    const today=state.now.slice(0,10),base=anchor||today;
    const start=mode===1?shift(base,-weekday(base)):mode===2?month(base,0):base;
    const end=mode===1?shift(start,6):mode===2?shift(month(start,1),-1):base;
    const days=[];
    for(let d=start;d<=end;d=shift(d,1)) days.push(d);
    const names=new Map(state.people.map(p=>[String(p.id),p.name]));
    const work=state.work.filter(w=>w.scheduled!==false).map(w=>{
      const id=String(w.person||0);
      if(!names.has(id)) names.set(id,unassigned);
      return {...w,id,k:w.repeat?5:kinds.indexOf(w.kind),day:w.due.slice(0,10),late:!!w.due&&w.due<state.now};
    });
    if(!names.has(person)) person='';
    const filtered=work.filter(w=>(!person||w.id===person)&&(!kind||w.k===Number(kind)));
    const dated=filtered.filter(w=>w.day>=start&&w.day<=end);
    const missing=filtered.filter(w=>!w.day);
    const rows=(undated?missing:dated.filter(w=>!late||w.late)).sort((a,b)=>a.due.localeCompare(b.due));
    const byDate=groupBy(rows,w=>w.day);
    const period=mode===1?format(start,{day:'numeric',...(start.slice(0,7)!==end.slice(0,7)?{month:'short'}:{})})+'–'+long(end):
      mode===0?long(base):format(base,{month:'long',year:'numeric'});
    const people=[...names].sort((a,b)=>a[1].localeCompare(b[1],'ru'));
    const flag=d=>d===today?'wc-today':weekday(d)>4?'wc-weekend':'';
    function cell(d,id){
      const tasks=(byDate.get(d)||[]).filter(w=>!id||w.id===id);
      const key=d+':'+id;
      const counts=colors.map(()=>0);
      for(const w of tasks) counts[w.late?kinds.length:w.k]++;
      const tags=counts.map((n,k)=>n?dot(k,n):'').join('');
      return '<button type="button" data-key="'+key+'" aria-expanded="'+(selected===key)+'" title="'+
        escape((names.get(id)||'Все сотрудники')+' · '+long(d)+' · '+tasks.length)+'" class="'+
        (mode===2?flag(d):'wc-cell')+(selected===key?' wc-chosen':'')+'">'+
        (mode===2?'<b>'+Number(d.slice(-2))+'</b>':'')+(tags||'<span class="wc-dash">—</span>')+'</button>';
    }
    function week(){
      const totals=groupBy(rows,w=>w.id);
      const visible=people.filter(([id])=>person?id===person:totals.has(id));
      return '<table><thead><tr><th>Сотрудник</th>'+days.map((d,i)=>'<th class="'+flag(d)+'">'+weekdays[i]+', '+d.slice(-2)+'</th>').join('')+
        '<th>Всего</th></tr></thead><tbody>'+visible.map(([id,name])=>'<tr><td>'+escape(name)+'</td>'+
          days.map(d=>'<td class="'+flag(d)+'">'+cell(d,id)+'</td>').join('')+'<td>'+(totals.get(id)?.length||0)+'</td></tr>').join('')+
        '</tbody><tfoot><tr><td>Всего за день</td>'+days.map(d=>'<td>'+(byDate.get(d)?.length||0)+'</td>').join('')+'<td>'+rows.length+'</td></tr></tfoot></table>';
    }
    function monthGrid(){
      return '<div class="wc-month">'+weekdays.map(d=>'<b>'+d+'</b>').join('')+'<div></div>'.repeat(weekday(start))+
        days.map(d=>cell(d,'')).join('')+'</div>';
    }
    function details(){
      const [d,id]=(selected||start+':').split(':');
      const items=rows.filter(w=>undated||(w.day===d&&(!id||w.id===id)));
      return '<div class="wc-detail"><div class="wc-bar"><h3>'+(undated?'Без срока':escape(names.get(id||person)||'Работы отдела')+' · '+long(d))+
        ' · '+items.length+'</h3>'+(undated?button('undated','К календарю'):mode?button('close','Свернуть ×'):'')+'</div>'+
        (items.map(w=>'<a class="wc-task" href="'+escape(w.href)+'"><b>'+(!w.due?'—':w.dateOnly?'До конца дня':w.due.slice(11,16))+'</b>'+
          dot(w.k,kinds[w.k])+'<span>'+escape(w.title)+'<small>'+escape(names.get(w.id))+
          (w.label&&w.label!==names.get(w.id)?' · '+escape(w.label):'')+'</small></span><em>'+
          (w.late?'<span class="wc-red">Просрочено</span> · ':'')+'Открыть →</em></a>').join('')||'<p>Работ нет</p>')+'</div>';
    }
    const previous=box.querySelector('.wc-scroll');
    const left=previous?.scrollLeft||0,top=previous?.scrollTop||0;
    const focus=box.contains(document.activeElement)?document.activeElement:null;
    box.innerHTML='<div class="wc-bar"><h2><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2v6m10-6v6M3 11h18M7 15h3m3 0h3"/></svg>Календарь работ ОТК</h2>'+
      (full?'<div class="wc-flex">'+['День','Неделя','Месяц'].map((m,i)=>button('mode'+i,m,i===mode)).join('')+'</div>':'')+
      '<div class="wc-flex"><span class="wc-count">Всего работ · '+rows.length+'</span>'+button('undated','Без срока · '+missing.length,undated)+
      button('late','Просрочено · '+dated.filter(w=>w.late).length,late)+button('expand',full?'Свернуть':'⛶　Развернуть')+'</div></div>'+
      '<div class="wc-tools">'+button('prev','←')+button('today','Сегодня')+button('next','→')+'<b>'+period+'</b>'+
      '<div class="wc-flex wc-filters"><select data-person-filter aria-label="Сотрудник">'+option('','Все сотрудники',person)+
      people.map(([id,name])=>option(id,name,person)).join('')+'</select><select data-kind-filter aria-label="Вид работы">'+
      option('','Все виды работ',kind)+kinds.map((k,i)=>option(i,k,kind)).join('')+'</select>'+button('reset','Сбросить')+'</div></div>'+
      '<div class="wc-legend">'+[...kinds,'Просрочено'].map((k,i)=>'<span style="--c:'+colors[i]+'"><i></i>'+k+'</span>').join('')+'</div>'+
      '<div class="wc-scroll">'+(undated||!mode?'':mode===1?week():monthGrid())+'</div>'+
      (undated||!mode||selected?details():!rows.length?'<p>В выбранном периоде работ нет</p>':'')+
      '<div class="wc-foot">Сроки открытых работ · МСК'+(mode&&!undated?' · Нажмите на ячейку для просмотра документов':'')+'</div>';
    if(previous){
      box.querySelector('.wc-scroll').scrollLeft=left;
      box.querySelector('.wc-scroll').scrollTop=top;
    }
    if(focus){
      const attr=['data-key','data-cal','data-person-filter','data-kind-filter'].find(k=>focus.hasAttribute(k));
      if(attr) box.querySelector('['+attr+'="'+focus.getAttribute(attr)+'"]')?.focus({preventScroll:true});
    }
  }
  return {update,reset};
})();
