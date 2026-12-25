'use strict';

const actPhases=[
  ['Оформлено',['issued','correct'],'ОТК','#d8b4fe'],
  ['На согласовании в ОТК',['head'],'Начальник ОТК','#f2c14e'],
  ['Описание обстоятельств',['facts'],'Мастер участка','#a9ceff'],
  ['Определение мер',['tech','techlead','design','designlead'],'ОГТ, ОИиР / КО','#ff9f68'],
  ['Согласование мер',['estimate','agree','deputy'],'ЗНУ','#e7d3a8'],
  ['Анализ принятых решений',['analysis'],'Инженер ОТК','#ffd06b'],
  ['Выполнение мер',['work','measures'],'Производство','#bef264'],
  ['Повторное предъявление',['check','inspection','await_actions','review','tech_again','lead_again','design_again'],'Инженер ОТК, контролёр','#93c5fd'],
  ['На утверждении',['final','redirect'],'Начальник ОТК','#fda4af'],
  ['Утверждено',['done'],'Начальник ОТК','#14b8a6']
];

function actPhaseIndex(route) {
  return actPhases.findIndex(([,keys])=>keys.includes(route.stage));
}

function actRibbon(task) {
  const {act}=task, r=act.route;
  const current=actPhaseIndex(r);
  return '<div class="ae-path">'+actPhases.map(([title,keys,owner],i)=>{
    if (keys.includes('estimate')) owner=(r.direction==='ЗРА'?'Менеджер проекта':'Начальник цеха')+', ЗНУ';
    const sent=keys.includes('final') && r.stage==='done';
    const event=sent?r.events.at(-2):r.events.slice().reverse().find(e=>keys.includes(e.stage) && !e.back);
    if (sent) title='Передано на утверждение';
    const skip=((keys.includes('work') && !r.plan?.length && !act.measures.length) || keys.includes('check')) && !r.reworked &&
      ['Брак','Допустить'].includes(r.decision) && current>=actPhaseIndex({stage:'estimate'});
    if (keys.includes('work') && ['check','inspection','await_actions'].includes(r.stage) && act.measures.some(m=>!m.completed))
      return '<div><b>Коррекция выполнена</b><small>Корректирующие действия в работе</small></div>';
    const state=skip?'skip':i<current || r.stage==='done'?'done':i===current?'now':'';
    if (state==='now') title=escape(r.label);
    if (!sent && state==='done' && event?.stage==='review') title=escape(event.title);
    if (keys.includes('head') && state==='done') title='Согласовано в ОТК';
    const info=skip?'Не требуется · '+r.decision:!i && state==='done' && !event?day(act.issued)+' · '+act.author:
      state==='now'?r.owners.join(', '):state==='done' && event?new Date(event.at).toLocaleDateString('ru-RU')+' · '+event.actor:
      keys.includes('done') && act.approver?act.approver:owner;
    return '<div class="'+state+'"><b>'+(state==='done'?'✓ ':state==='now'?'● ':'')+title+'</b><small title="'+escape(info)+'">'+escape(info)+'</small></div>';
  }).join('')+'</div>';
}

function actDecision(value) {
  const choices=[['Доработать','Оценка доработки → повторный контроль','gold'],
    ['Брак','Согласование без доработки','red'],['Допустить','Обоснование допуска → согласование','green']];
  return '<fieldset><legend>Решение по акту</legend><div class="ae-grid">'+choices.map(([name,desc,tone])=>
    '<label class="ae-choice '+tone+'"><input type="radio" name="decision" value="'+name+'" '+(name===value?'checked':'')+'><b>'+name+
    '</b><small>'+desc+'</small></label>').join('')+'</div></fieldset>';
}

function actDefects(task) {
  const issues=task.act?.route?.issues;
  return issues ? [...new Set(issues.map(row=>row.defect))] : task.card?.defects || [];
}

function issuePicker(field,label,row) {
  const entries=Object.entries(data[label]||{});
  return '<select aria-label="'+label+'" data-field="'+field+'"><option value="">'+
    (entries.length?(field==='cause'?'Выберите причину из справочника':'Выберите код'):'Справочник пуст')+'</option>'+
    entries.map(([code,name])=>'<option value="'+escape(code)+'" '+(code===row[field]?'selected':'')+'>'+
      escape(code+' — '+name)+'</option>').join('')+'</select>';
}

function issueRow(row={}) {
  return '<div class="ae-issue"><span></span><input aria-label="№ изделия" data-field="serial" maxlength="200" value="'+escape(row.serial)+'">'+
    '<textarea aria-label="Описание несоответствия" data-field="description" maxlength="16000">'+escape(row.description)+'</textarea>'+
    issuePicker('defect','Код дефекта НП',row)+
    '<button type="button" class="button secondary" data-repeat-issue title="Добавить несоответствие этого изделия">+ НП</button>'+
    '<button type="button" class="button secondary" data-remove-issue aria-label="Удалить несоответствие">×</button></div>';
}

function issueEditor(task) {
  const {act:{route:r},fields,card}=task;
  const rows=r.draft?.issues ?? r.issues ?? Array.from({length:Math.min(card.np,100)},(_,i)=>({
    serial:card.np===1 && fields.serial?fields.serial:String(i+1),description:i?'':card.description
  }));
  return '<section class="ae-issues"><div class="ap-tools"><h4>Описание несоответствий · изделий с НП '+card.np+' из '+card.checked+'</h4>'+
    '<button type="button" class="button secondary" data-add-issue>+ Строка</button></div>'+
    '<div class="ae-issue-head"><b>№</b><b>№ изделия</b><b>Описание несоответствия</b><b>Код дефекта НП</b></div>'+
    '<div class="ae-issue-list">'+rows.map(issueRow).join('')+'</div>'+
    '<p>Проверьте номера изделий. Для каждого несоответствия выберите код дефекта. «+ НП» добавляет строку для того же изделия. Причину укажете после согласования мер.</p></section>';
}

function actField(label,value,cls='') {
  return '<div class="ae-field '+cls+'"><strong>'+escape(label)+'</strong><span>'+escape(value)+'</span></div>';
}

function resolvedIssues(route) {
  const resolved=new Set();
  if (route.stage!=='done') return resolved;
  for (const round of route.rechecks || []) {
    for (const finding of round.findings || []) {
      const issue=route.issues?.[finding.index];
      if (!issue || issue.defect!==finding.defect || normalize(issue.serial)!==normalize(finding.serial)) continue;
      if (finding.ok) resolved.add(finding.index);
      else resolved.delete(finding.index);
    }
  }
  return resolved;
}

function resolvedBadge(resolved,index) {
  return resolved?.has(index)?' <span class="ae-badge green">✓ Устранено</span>':'';
}

function issueSummary(rows,resolved) {
  return rows.map((row,index)=>'<article class="ae-finding"><b>'+escape([row.serial && 'Изделие № '+row.serial,row.defect,row.description].filter(Boolean).join(' · '))+resolvedBadge(resolved,index)+'</b>'+
    [['Код причины НП',row.cause],['Код дефекта НП',row.defect]].map(([label,code])=>
      actField(label,[code || 'Не указан',data[label]?.[code]].filter(Boolean).join(' · '))).join('')+'</article>').join('');
}

function groupedIssues(rows) {
  const groups=new Map();
  rows.forEach((row,index)=>{
    const key=row.serial.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push({row,index});
  });
  return [...groups.values()];
}

function analysisSummary(r,own,cycle) {
  const events=r.events.slice().reverse();
  const line=(name,sub,body)=>'<div class="line"><div><b>'+escape(name)+'</b><small>'+escape(sub)+'</small></div><div>'+escape(body)+'</div></div>';
  const opinions=[['facts','Мастер участка','Описание обстоятельств'],['tech','Технолог','ОГТ / ГТРиПП'],['design','Конструктор',r.designer?.department || 'ОИиР / КО']].map(([stage,title,role])=>{
    const e=events.find(e=>e.stage===stage && !e.back);
    return line(title,role,e?.values.facts || e?.values.note || e?.values.decision || '—');
  }).join('');
  const plan=r.plan||[];
  return '<div class="pair"><h3>'+(own?'Ваш шаг':'Текущий этап')+' · Анализ принятых решений</h3><span class="pill">Инженер ОТК</span></div>'+
    (own?'<p>Проверьте согласованные меры и укажите причину каждого несоответствия.</p>':'')+
    '<h4>Обстоятельства и заключения</h4><div class="group">'+opinions+'</div>'+
    '<h4>Согласованные меры · Цикл № '+cycle.number+' · '+plan.length+'</h4>'+cycleApprovals(cycle)+
    '<div class="group">'+plan.map(m=>line(m.category==='correction'?'Коррекция':'Корректирующее действие',m.name+' · '+day(m.due),m.description)).join('')+'</div>'+
    (!r.issues?.length?'<p>В этом акте нет строк несоответствий. Верните его на уточнение для корректировки в ОТК.</p>':'');
}

function classification(r) {
  return groupedIssues(r.draft?.issues || r.issues).map(group=>
    '<section class="issue"><div class="pair"><h4>Классификация несоответствий · Изделие № '+escape(group[0].row.serial)+'</h4>'+
    '<span class="pill" aria-live="polite">'+causeProgress(group.filter(x=>x.row.cause).length,group.length)+'</span></div>'+
    group.map(({row,index})=>'<div class="finding" data-index="'+index+'"><b>'+(index+1)+'. '+escape(row.description)+'</b>'+
      '<div class="pick"><div><small>Код дефекта НП · указан при оформлении</small><div class="read">'+
      escape([row.defect,data['Код дефекта НП']?.[row.defect]].filter(Boolean).join(' — '))+'</div></div>'+
      '<label><small>Код причины НП <span class="gold">*</span></small>'+issuePicker('cause','Код причины НП',row)+'</label></div></div>').join('')+'</section>'
  ).join('');
}

function causeProgress(n,total) {
  return total===1?(n?'Причина определена':'Причина не определена'):'Указано причин · '+n+' из '+total;
}

document.addEventListener('change',e=>{
  if (!e.target.matches('.ae .issue select')) return;
  const group=e.target.closest('.issue'), picks=[...group.querySelectorAll('select')];
  group.querySelector('.pill').textContent=causeProgress(picks.filter(x=>x.value).length,picks.length);
});

function deputyPicker(r) {
  const people=(data.participants?.rows||[]).filter(p=>p.id>0 && p.roles.includes('deputy'));
  const selected=r.draft?.deputy ?? r.deputy?.id;
  return '<label class="ae-tech">Согласует меры · ЗНУ *<select name="deputy" required><option value="">Выберите ЗНУ</option>'+
    people.map(p=>'<option value="'+p.id+'" '+(selected===p.id?'selected':'')+'>'+escape(p.name)+'</option>').join('')+
    '</select></label>'+(people.length?'':'<p>Назначьте роль ЗНУ в справочнике «Участники актов и роли».</p>');
}

function specialistPicker(r) {
  const tech=r.stage==='facts', key=tech?'technologist':'designer';
  const title=tech?'технолога':'конструктора';
  const people=(data.participants?.rows||[]).filter(p=>p.id>0 && p.roles.includes(tech?'tech':'design') &&
    (!p.techDirection || p.techDirection===r.direction));
  const selected=r.draft?.[key] ?? r[key]?.id;
  const option=p=>'<option value="'+p.id+'" '+(p.id===selected?'selected':'')+'>'+
    escape([p.name,tech?'':p.department].filter(Boolean).join(' · '))+(p.manager?'':' · руководитель не назначен')+'</option>';
  const groups=[...new Set(people.map(p=>p.department))].sort();
  const options=tech?people.map(option).join(''):groups.map(dept=>
    '<optgroup label="'+escape(dept||'Подразделение не указано')+'">'+
      people.filter(p=>p.department===dept).map(option).join('')+'</optgroup>').join('');
  return '<label class="ae-tech">ФИО '+title+' · '+escape(r.direction)+' *'+
    '<select name="'+key+'" required><option value="">Выберите '+title+'</option>'+options+'</select></label>'+
    (people.length?'':'<p class="ae-note">Проверьте учётную запись, роль и направление в справочнике «Участники актов и роли».</p>');
}

function supervisorText(person) {
  return person.name+(person.substituting?' · замещает '+person.manager:'');
}

function estimateTable(r,event=null) {
  const edit=!event, items=edit?r.issues.filter((_,i)=>!r.remaining || r.remaining.includes(i)):event.items, plan=edit?r.plan:event.activities;
  const key=r.direction==='ЗРА'?'cost':'resources';
  const previous=r.events.at(-1)?.stage==='deputy'?r.events.at(-2)?.estimates:null;
  const saved=edit?(r.draft?.estimates ?? previous):event.estimates;
  const rows=new Map((saved||[]).map(x=>[x.issue+'-'+x.measure,x]));
  const guidance=key==='cost'?'Руководитель или менеджер проекта оценивает целесообразность доработки по стоимости и сроку.':
    'Начальник цеха или его заместитель проверяет, хватит ли ресурсов для доработки в указанный срок.';
  const hint=edit?'<p>'+guidance+' Меры согласует ЗНУ.'+
    (items.length>1?' Снимите отметку, если мероприятие не относится к этому НП.':'')+'</p>':'';
  return '<div class="ap-plans ae-estimates">'+hint+items.map((item,i)=>{
    const lines=plan.map((m,j)=>{
      const row=rows.get(i+'-'+j);
      if (!edit && !row) return '';
      const active=!!row || !saved;
      const toggle=edit && items.length>1?'<input type="checkbox" aria-label="Применить мероприятие к НП" '+(active?'checked':'')+'>':'';
      const value=edit?'<label>'+r.fields[key]+(key==='cost'?'<input inputmode="decimal" value="'+escape(row?.cost||'')+'">':
        '<textarea maxlength="3000" rows="2">'+escape(row?.resources||'')+'</textarea>')+'</label>'+
        '<label>Срок доработки<input type="date" value="'+escape(row?.term||m.due||'')+'"></label>':
        '<div><small>'+r.fields[key]+'</small>'+escape(row[key])+'</div><div><small>Срок доработки</small>'+day(row.term)+'</div>';
      return '<div class="ae-estimate" data-issue="'+i+'" data-measure-index="'+j+'"><div>'+toggle+
        '<b>'+escape(planKinds[m.category])+'</b><div>'+escape(m.description)+'</div><small>Автор · '+escape(m.author)+'</small></div>'+
        '<div><small>Исполнитель · плановый срок</small>'+escape(m.name)+' · '+day(m.due)+'</div>'+
        '<fieldset '+(active?'':'disabled')+'>'+value+'</fieldset></div>';
    }).join('');
    return '<h4>Изделие № '+escape(item.serial)+' · НП № '+(i+1)+' · '+escape(item.defect)+' · '+escape(item.description)+'</h4>'+lines;
  }).join('')+'</div>';
}

document.addEventListener('change',e=>{
  if (e.target.matches('.ae-estimate input[type=checkbox]'))
    e.target.closest('.ae-estimate').querySelector('fieldset').disabled=!e.target.checked;
});

function repeatAssignment(task) {
  const r=task.act.route;
  const selected=r.draft?.directory_assignee?'staff:'+r.draft.directory_assignee:r.draft?.inspector;
  const {options,hint}=inspectorChoices(selected,true);
  return '<div class="ae-note">Проверьте результаты коррекции. Корректирующие действия можно завершить параллельно с контролем. Контролёр получит задание по оставшимся несоответствиям.</div>'+
    '<div class="ae-grid"><label>Контролёр ОТК *<select name="inspector" required><option value="">Выберите контролёра</option>'+
    options+'</select>'+hint+'</label>'+textField('Срок контроля * · по умолчанию 1 рабочий день','due',{type:'date',required:true,value:r.draft?.due || controlData.next_workday})+'</div>'+
    (options?'':'<p>Добавьте контролёра в справочник сотрудников ОТК.</p>');
}

function repeatReadings(row) {
  return row.findings.map(x=>'<div class="ae-reading'+(x.ok?' ae-pass':'')+'"><div>Изделие № '+escape(x.serial)+' · НП № '+(x.index+1)+
      ' · '+escape(x.defect)+'<small>'+escape(x.description)+'</small></div><div>Факт · '+escape(x.fact)+
      '<small>'+escape(x.tool)+'</small><b class="'+(x.ok?'green':'red')+'">'+(x.ok?'Соответствует':'Не соответствует')+'</b></div></div>').join('');
}

function repeatMaterial(row,index) {
  const title='<h4>Контроль после доработки · Проверка № '+(index+1)+'</h4>';
  const owner='<p>Контролёр ОТК · '+escape(row.assignee)+' · Задание '+taskLink(row.task)+'</p>';
  if (!row.findings) return title+owner+'<p class="ae-note">Ожидается результат · Срок '+day(row.due)+'</p>';
  const tone=row.findings.every(x=>x.ok)?'green':'red';
  return title+'<div class="ae-grid"><div><small>Карта контроля</small>'+resultLink(row.task)+' · '+day(row.date)+
    '</div><div><small>Итог</small><span class="ae-badge '+tone+'">'+escape(row.verdict)+'</span></div></div>'+
    owner+repeatReadings(row)+controlLink('controlResults/'+row.task,'Открыть результат после доработки ›');
}

function repeatResult(row,event,recordedAt) {
  const submitted=recordedAt?new Date(recordedAt).toLocaleString('ru-RU'):day(row.date);
  const status=row.verdict || 'Задание выдано · ожидается карта контролёра';
  const tone=row.findings?(row.findings.every(x=>x.ok)?'green':'red'):'gold';
  return '<article class="ae-repeat"><b>Повторный контроль · задание '+taskLink(row.task)+'</b>'+
    '<p class="'+tone+'"><b>'+escape(status)+'</b></p>'+
    (event?actField('Выдал задание',(row.review_issuer?row.review_issuer+' (пример)':event.actor)+' · '+new Date(event.at).toLocaleString('ru-RU')):'')+
    actField('Контролёр ОТК',row.assignee)+actField('Срок контроля',day(row.due))+
    (event?.values.note?actField('Комментарий',event.values.note):'')+
    (row.findings?actField('Результат внёс',row.author+' · '+submitted)+
      '<p>Карта повторного контроля · '+resultLink(row.task)+'</p>'+
      repeatReadings(row):'')+'</article>';
}

function actInputs(task) {
  const r=task.act.route;
  const primary=r.options.filter(o=>!o.back);
  const returns=r.options.filter(o=>o.back && o.target!=='amend');
  const amend=r.options.find(o=>o.target==='amend');
  const planning=['tech','design'].includes(r.stage) && primary.length;
  const preset={decision:r.decision,...r.draft};
  const waiting=r.stage==='work' && task.act.measures.some(m=>!m.completed && m.category!=='corrective');
  const locked=waiting || (planning && !r.decisions.includes(preset.decision));
  const keys=new Set(primary.flatMap(o=>o.fields));
  const fields=[...keys].map(key=>key==='decision'?actDecision(preset.decision):
    textField(r.fields[key],key,{value:preset[key],limit:3000,type:key==='term'?'date':key==='cost'?'text':'textarea'})).join('');
  const button=o=>'<button type="button" class="button ae-go" data-next="'+o.target+'" '+(locked && !o.back?'disabled':'')+' >'+(o.back?'← ':'')+escape(o.label)+(o.back || o.label.includes('→')?'':' →')+'</button>';
  const returnButtons=returns.map(button).join('');
  const returnActions=r.stage==='deputy' && returns.length>1?
    '<details class="ae-returns"><summary class="button secondary">Вернуть на доработку</summary>'+
    '<div>'+returnButtons+'</div></details>':returnButtons;
  const main=primary.length || returns.length ? '<form class="ae-step">'+
    (['issued','correct'].includes(r.stage)?issueEditor(task):'')+fields+
    (r.stage==='check'?repeatAssignment(task):'')+
    (r.stage==='estimate' && r.issues?.length && r.plan?.length?estimateTable(r):'')+
    (r.stage==='deputy' && r.direction==='КиГО' && r.decision==='Доработать'?
      '<div class="ae-note">Цех подтвердил возможность доработки. Оцените её целесообразность и согласуйте меры или верните их в цех на пересмотр.</div>':'')+
    (r.stage==='analysis' && primary.length?classification(r):'')+
    (planning && r.rechecks?.length?'<h4>Мероприятия · Цикл № '+(r.rechecks.length+1)+'</h4>':'')+
    (planning?'<fieldset class="ap-editor" aria-label="Мероприятия" '+(locked?'disabled':'')+'>'+
      '<div class="ae-note">Чтобы добавить мероприятия, сначала выберите решение по акту.</div>'+
      measureTables(r,true)+'</fieldset>':'')+
    textField((r.stage==='analysis'?'Комментарий инженера ОТК':'Комментарий к шагу')+(returns.length?' · обязателен при возврате':''),'note',{value:preset.note,type:'textarea',limit:3000})+
    (['estimate','agree'].includes(r.stage)?deputyPicker(r):'')+
    (waiting?'<div class="ae-note">Для повторного предъявления завершите коррекцию по всем несоответствиям.</div>':'')+
    (['facts','techlead'].includes(r.stage)?specialistPicker(r):'')+
    (['tech','tech_again','design','design_again'].includes(r.stage)?'<div class="ae-note">Согласует · <b>'+
      (r.supervisor?escape(supervisorText(r.supervisor)):'Проверьте руководителя и замещение в справочнике «Участники актов и роли»')+'</b></div>':'')+
    '<div class="ae-buttons"><div>'+returnActions+'</div><div>'+primary.map(button).join('')+'</div></div></form>':'';
  return main+(amend?'<details><summary>Изменить решение ОТК</summary><form>'+actDecision(r.decision)+
    textField('Основание изменения','correction',{type:'textarea',limit:3000})+button(amend)+'</form></details>':'');
}

document.addEventListener('change',e=>{
  if (!e.target.matches('.ae-step input[name=decision]:checked')) return;
  const form=e.target.form;
  const editor=form.querySelector('.ap-editor');
  if (!editor) return;
  editor.disabled=false;
  form.querySelector('[data-next=techlead],[data-next=designlead]').disabled=false;
});

function actEvent(r,e,history=false) {
  const actor='<small>'+escape(e.actor)+' · '+new Date(e.at).toLocaleString('ru-RU')+'</small>';
  const title='<b>'+escape(e.title)+' → '+escape(e.action)+'</b>';
  return '<article class="ae-event">'+(history?actor+title:'<div class="ae-pair">'+title+actor+'</div>')+
    (e.task?'<div>Задание ОТК '+taskLink(e.task)+'</div>':'')+
    (e.deputy?actField('Согласует меры','ЗНУ · '+e.deputy.name):'')+
    (e.designer?actField('Конструктор',[e.designer.name,e.designer.department].filter(Boolean).join(' · ')):'')+
    (e.supervisor?actField('Согласующий',supervisorText(e.supervisor)):'')+
    (e.technologist?actField('Технолог',e.technologist.name):'')+
    Object.entries(e.values).map(([k,v])=>actField(r.fields[k],v,k==='decision'?'ae-decision':'')).join('')+
    (e.estimates?estimateTable(r,e):'')+
    (history && e.issues?issueSummary(e.issues):'')+
    (history?(e.plan||[]).map(m=>'<div>'+escape([planKinds[m.category],m.description,m.name,day(m.due)].join(' · '))+'</div>').join(''):'')+'</article>';
}

function actFiles(task,photo) {
  return (task.act.route.files||[]).filter(f=>f.photo===photo).map(f=>{
    const url='/api/workflow/'+task.id+'/material/'+f.id;
    return '<a href="'+url+'" download="'+escape(f.name)+'">'+(photo?'<img loading="lazy" src="'+url+'" alt="">':'')+escape(f.name)+'</a>';
  }).join('') || '<p>Пока нет вложений</p>';
}

function groupActCycles(act) {
  const r=act.route;
  const cycles=Array.from({length:actCycleNumber(act)},(_,i)=>({
    number:i+1,round:r.rechecks?.[i],events:[],measures:[],status:'В работе',tone:'gold'
  }));
  // A failed inspection closes its own cycle. Other returns stay in the same cycle.
  // Route order is authoritative even when several events share a timestamp.
  let index=0;
  for (const event of r.events) {
    cycles[index].events.push(event);
    if (event.stage==='inspection' && event.back && index+1<cycles.length) index++;
  }
  for (const measure of act.measures) cycles[measure.cycle ?? 0].measures.push(measure);
  for (const cycle of cycles) {
    if (cycle.round?.verdict==='Не соответствует') {
      cycle.status='Повторный контроль не пройден';
      cycle.tone='red';
    } else if (cycle.round?.verdict==='Соответствует') {
      cycle.status='Повторный контроль пройден';
      cycle.tone='green';
    } else if (cycle.round) {
      cycle.status='Ожидается результат повторного контроля';
    }
  }
  if (r.stage==='done') {
    const last=cycles.at(-1);
    last.status=(last.round?last.status+' · ':'')+'Акт утверждён';
    last.tone='green';
  }
  return cycles;
}

function cycleApprovals(cycle) {
  return cycle.events.filter(e=>e.stage==='deputy' && !e.back).map(e=>
    '<article class="ae-cycle-approval"><b>✓ Согласовано ЗНУ · Цикл № '+cycle.number+'</b>'+
    '<div>'+escape(e.actor)+' · '+new Date(e.at).toLocaleString('ru-RU')+'</div>'+
    actField('Комментарий',e.values.note || 'Не указан')+'</article>').join('');
}

function cycleTitle(cycle) {
  return 'Цикл № '+cycle.number+' · <span class="'+cycle.tone+'">'+cycle.status+'</span>';
}

function cycleEvents(act,cycle) {
  const entries=cycle.events.map(e=>({at:e.at,html:actEvent(act.route,e,true)}));
  for (const m of cycle.measures.filter(m=>m.recorded_at)) {
    entries.push({at:m.recorded_at,html:'<article><small>Тестовый режим · '+new Date(m.recorded_at).toLocaleString('ru-RU')+
      '</small><b>'+escape(m.description)+'</b><div>Исполнитель · '+escape(m.executor_name)+
      '</div><div>Результат внёс · '+escape(m.completed_by)+'</div></article>'});
  }
  entries.reverse().sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  if (cycle.number===1) entries.push({html:'<article>'+day(act.issued)+' · '+escape(act.author)+' · Оформлен акт</article>'});
  return entries;
}

function actMaterials(task,cycles,resolved) {
  const {card,act}=task, r=act.route;
  let eventCount=0;
  const history=cycles.slice().reverse().map((cycle,index)=>{
    const entries=cycleEvents(act,cycle);
    eventCount+=entries.length;
    return '<details class="ae-cycle-history"'+(index?'':' open')+'><summary>'+cycleTitle(cycle)+'</summary>'+
      (entries.map(e=>e.html).join('') || '<p>В этом цикле пока нет записей.</p>')+'</details>';
  }).join('');
  const rounds=r.rechecks||[];
  const cardCount=1+rounds.filter(row=>row.findings).length;
  const results=(rounds.length?'<h4>Первичный контроль</h4>':'')+
    '<div class="ae-grid"><div><small>Карта контроля</small>'+resultLink(task.id)+'</div><div><small>Итог</small><span class="ae-badge red">Не соответствует</span></div></div>'+
    '<div class="ae-grid"><div><small>В партии</small>'+fmt(task.quantity)+'</div><div><small>Проверено</small>'+fmt(card.checked)+'</div><div><small>Изделий с НП</small>'+fmt(card.np)+'</div></div>'+
    (r.issues?groupedIssues(r.issues).map(group=>'<h4>Изделие № '+escape(group[0].row.serial)+' · Несоответствий '+group.length+'</h4>'+
      group.map(({row,index})=>'<article><b class="red">'+(index+1)+'. '+escape(row.defect)+' · '+escape(row.description)+resolvedBadge(resolved,index)+'</b></article>').join('')).join(''):'')+
    '<h4>Данные контролёра</h4><p>'+escape(card.description)+'</p>'+
    card.measurements.map(m=>'<div class="ae-reading"><div><small>Параметр</small>'+escape(m.parameter)+'<small>'+escape(m.tool)+'</small></div>'+
      '<div><small>Факт</small>'+escape(['first','middle','last'].filter(k=>m[k+'_value']).map(k=>[m[k],m[k+'_value']].filter(Boolean).join(' — ')).filter(Boolean).join(' · ') || '—')+
      '<small>'+escape(m.np_decisions || m.note)+'</small></div></div>').join('')+
    controlLink('controlResults/'+task.id,rounds.length?'Открыть первичный результат ›':'Открыть результат контроля ›')+
    rounds.map(repeatMaterial).join('')+
    '<h4>Фото акта</h4><div class="ae-files" data-files="photo">'+actFiles(task,true)+'</div>';
  const files=r.files||[], count=files.filter(f=>f.photo).length;
  const tabs=[['Результаты контроля',cardCount,results],['Фото',count,'<div class="ae-files" data-files="photo">'+actFiles(task,true)+'</div>'],
    ['Файлы',files.length-count,'<div class="ae-files" data-files="file">'+actFiles(task,false)+'</div>'],['История',eventCount,history]];
  return '<aside class="ae-panel"><h3>Материалы акта</h3><div class="ae-tabs">'+tabs.map(([name,n],i)=>
    '<button class="button secondary" data-tab="'+i+'" aria-pressed="'+(!i)+'">'+name+' <span>'+n+'</span></button>').join('')+'</div>'+
    tabs.map(([,n,body],i)=>'<section data-panel="'+i+'" '+(i?'hidden':'')+'>'+body+'</section>').join('')+
    (r.options.length?'<label class="ae-upload">＋ Фото / файл<input type="file" hidden></label>':'')+'</aside>';
}

function roundCard(cycle) {
  const issued=cycle.events.find(e=>e.stage==='check' && e.task===cycle.round.task);
  const submitted=cycle.events.find(e=>e.stage==='inspection');
  return repeatResult(cycle.round,issued,submitted?.at);
}

function actCycles(task,cycles) {
  return cycles.map(cycle=>{
    const analysis=task.act.route.stage==='analysis' && cycle===cycles.at(-1);
    const approvals=analysis?'':cycleApprovals(cycle);
    const heading=cycles.length>1 || cycle.round?'<h4>'+cycleTitle(cycle)+'</h4>':'';
    return heading+approvals+actMeasureRows(task,cycle.measures,'Выполнение мер')+
      (cycle.round?roundCard(cycle):'');
  }).join('');
}

function actMeasureRows(task,measures,title) {
  if (!measures.length) return '';
  return '<h4>'+title+' · '+measures.filter(m=>m.completed).length+' из '+measures.length+'</h4>'+
    measures.map((m,i)=>{
      const canFinish=!m.completed && !isSupplyViewer() && task.act.status==='open' && (m.owner===controlData.user.id || canAct('head'));
      const late=!m.completed && m.due<controlData.today;
      const extra=(m.transfers||[]).map(t=>'<small>'+escape(t.day+' · '+t.actor+' · '+t.before+' → '+t.after+' · '+t.reason)+'</small>').join('');
      const files=(task.act.route.files||[]).filter(f=>f.measure===m.id).map(f=>'<a href="/api/workflow/'+task.id+'/material/'+f.id+'" download="'+escape(f.name)+'">'+escape(f.name)+'</a>').join(' · ');
      const id=task.id+'-'+m.id;
      const status=m.completed?'<span class="green">✓ Выполнено '+day(m.completed)+'</span>':'<small>В работе</small>';
      return '<div class="ae-measure" data-measure="'+m.id+'"><small>'+escape(planKinds[m.category] || 'Мера')+'</small>'+
        '<div class="ae-pair"><b>'+(i+1)+'. '+escape(m.description)+'</b>'+status+'</div>'+
        '<div class="ae-pair">'+actField('Исполнитель',m.executor_name||m.name)+
          actField('Срок',day(m.due),late?'ae-due red':'ae-due')+'</div>'+
        actField('Автор',m.author||task.act.author)+
        (m.cause?actField('Причина',m.cause):'')+(m.defect?actField('Код дефекта',m.defect):'')+
        extra+'<div class="ap-files">'+files+'</div>'+
        (canFinish?'<div class="ae-tools">'+controlButton('measure-result','Внести результат',id)+
          controlButton('delegate','Передать',id)+'<label class="ae-upload">＋ Файл<input type="file" hidden></label></div>':'')+
        (m.result?actField('Результат',m.result,'ae-outcome')+
          (!m.executor_name && m.completed_by?actField('Внёс',m.completed_by):'')+
          (m.delay?actField('Причина просрочки',m.delay,'ae-delay'):''):'')+'</div>';
    }).join('');
}

function failedMeasurements(task) {
  const {issues=[],rechecks=[]}=task.act.route;
  return issues.map((issue,index)=>{
    const latest=repeatFinding(rechecks.at(-1),issue,index);
    if (!latest || latest.ok) return '';
    const readings=primaryReadings(task.card,issue.serial);
    const primary=ambiguousReading(issues,issue,readings)?null:readings[0];
    const series=[primary?.fact,...rechecks.map(row=>repeatFinding(row,issue,index)?.fact)].filter(Boolean);
    const label='Изделие № '+issue.serial+' · НП № '+(index+1)+' · '+issue.defect;
    const requirement=primary?.parameter?.replace(/не более\s+/i,'≤ ');
    return '<div>'+escape(label)+' · <b>'+escape(series.join(' → '))+'</b>'+
      (requirement?' · Норма '+escape(requirement):'')+
      (primary?'':' · Первичные замеры в карте '+resultLink(task.id))+'</div>';
  }).join('');
}

function reworkSummary(task,cycles) {
  const {route,measures}=task.act;
  if (!['review','final','done'].includes(route.stage) || !route.rechecks?.length) return '';
  const count=rows=>rows.filter(m=>m.completed).length+' из '+rows.length;
  const passed=cycles.at(-1).round?.verdict==='Соответствует';
  const complete=passed && measures.length && measures.every(m=>m.completed);
  const rows=cycles.map(({number,measures,round})=>{
    const tone=round?.verdict==='Соответствует'?'green':round?.verdict?'red':'';
    return '<div class="ae-pair"><b>Цикл № '+number+' · Мероприятия '+count(measures)+'</b>'+
      '<span class="'+tone+'">'+escape(round?.verdict || 'Нет результата')+'</span></div>';
  }).join('');
  const issues=route.issues || [];
  const readings=issues.map((issue,index)=>{
    const initial=primaryReadings(task.card,issue.serial);
    const primary=ambiguousReading(issues,issue,initial)?null:initial[0];
    const series=cycles.map(({round})=>{
      const finding=round && repeatFinding(round,issue,index);
      return finding?'<strong class="'+(finding.ok?'green':'red')+'">'+escape(finding.fact)+'</strong>':'—';
    });
    const label='Изделие № '+issue.serial+' · НП № '+(index+1)+' · '+issue.defect;
    return '<div>'+escape(label)+(primary?.parameter?' · '+escape(primary.parameter):'')+
      ' · '+[primary?escape(primary.fact):resultLink(task.id),...series].join(' → ')+'</div>';
  }).join('');
  return '<article class="ae-rework-summary">'+
    (complete?'<strong class="ae-rework-pass">✓ Все мероприятия выполнены. Соответствие подтверждено повторным контролем</strong>':'')+
    '<h4>Итоги доработки · Циклов '+cycles.length+' · Выполнено мероприятий '+count(measures)+'</h4>'+rows+
    (readings?'<small>Замеры · первичный контроль → повторные проверки</small>'+readings:'')+'</article>';
}

function actEditor(task,actions) {
  const {act,fields:f,card:c}=task, r=act.route, last=r.events.at(-1);
  const [,,,color]=actPhases[actPhaseIndex(r)];
  const cycles=groupActCycles(act), cycle=cycles.length;
  const phase=r.label+(cycle>1?' · Цикл № '+cycle:'');
  const own=r.options.some(o=>o.target!=='amend'), done=r.stage==='done';
  const tone=r.decision==='Брак'?'red':r.decision==='Допустить'?'green':'gold';
  const block=(title,summary,body)=>'<details><summary><b>'+title+'</b> '+escape(summary)+'</summary>'+body+'</details>';
  const fact=(label,value)=>'<div><small>'+label+'</small><b>'+escape(value || '—')+'</b></div>';
  const rounds=r.rechecks||[];
  const returned=r.stage==='tech' && last?.stage==='inspection' && last.back;
  const pendingCycle=!r.decision && rounds.at(-1)?.verdict==='Не соответствует';
  const decisionLine=pendingCycle?'Решение по циклу № '+(rounds.length+1)+' — <b class="gold">Ожидается</b>':
    'Решение по акту <b class="'+tone+'">'+escape(r.decision || 'Ещё не принято')+'</b>';
  const repeatApproval=['techlead','designlead'].includes(r.stage) && rounds.length>0;
  const designRepeat=r.stage==='design' && rounds.length>0;
  const stepTitle=designRepeat?'Повторное определение мер · цикл № '+(rounds.length+1):repeatApproval?'Повторное согласование мер · цикл № '+(rounds.length+1):returned?'Повторное определение мер · цикл № '+(rounds.length+1):r.label;
  const owners=r.owners.filter(name=>!own || name!==controlData.user.name);
  const cycleHistory=actCycles(task,cycles);
  const decisions=r.events.filter(e=>e.values.decision).map(e=>actEvent(r,e)).join('');
  const resolved=resolvedIssues(r);
  const confirmed=done && r.decision==='Доработать' && rounds.at(-1)?.verdict==='Соответствует' &&
    r.issues?.length && resolved.size===r.issues.length;
  const approvedAt=done && last?.at?new Date(last.at).toLocaleString('ru-RU'):'';
  const info=done?(confirmed?'<div><small>Итоговый результат</small><b class="green">Соответствие подтверждено</b></div>':'')+
    fact('Утвердил',act.approver)+fact('Дата и время утверждения',approvedAt):
    fact('НП из проверенных',c.np+' из '+c.checked+' шт.')+fact('Подготовил',act.author);
  const blocks=block('Блок 1 · ТМЦ',f.product,'<div class="ae-grid">'+Object.entries(f).filter(([k,v])=>v).map(([k,v])=>fact(taskFields[k]||k,v)).join('')+'</div>')+
    block('Блок 2 · Несоответствия',r.issues?'Строк · '+r.issues.length:c.description,r.issues?issueSummary(r.issues,resolved):'<p>'+escape([...c.causes,...c.defects].map(code=>[code,data['Код дефекта НП']?.[code]||data['Код причины НП']?.[code]].filter(Boolean).join(' · ')).join(', '))+'</p>')+
    block('Блок 3 · Решения и меры',r.decision || 'Ожидает решения',decisions || 'Решений пока нет')+
    block('Блок 4 · Результаты после доработки',rounds.length?'Проверок · '+rounds.length+' · '+(rounds.at(-1).verdict || 'Ожидается результат'):act.recheck || 'Результаты повторного контроля',
      r.events.filter(e=>e.stage!=='inspection' && (e.values.check || e.values.work)).map(e=>actEvent(r,e)).join('')+
      cycles.filter(c=>c.round).map(roundCard).join('')||'Нет записей')+
    block('Участники',act.author,[...new Set(r.events.map(e=>e.role+' · '+e.actor))].map(x=>'<p>'+escape(x)+'</p>').join('')||escape('Подготовил · '+act.author))+
    block('Реквизиты акта',r.direction+' · '+act.number,day(act.issued)+' · '+requestLink(task.request_id)+' '+(isSupplyViewer()?'':taskLink(task.id)));
  const prior=r.events.slice().reverse().find(e=>e.values.decision);
  const review=['tech','design'].includes(r.stage) && own;
  const analysis=r.stage==='analysis';
  return '<div class="ae'+(analysis?' analysis':'')+'" data-act="'+task.id+'"><div class="ae-bar">'+controlLink('controlActs','← Все акты')+
    '<h2>Акт несоответствия ОК № '+escape(act.number)+' от '+day(act.issued)+'</h2><span class="ae-badge" style="background:'+color+'">'+escape(phase)+'</span><span>'+
    escape(f.product)+' · '+r.direction+'</span><div>'+(own?'<button class="button ae-go" data-save-act>Сохранить</button>':'')+actions+'</div></div>'+
    actRibbon(task)+'<div class="ae-line">'+decisionLine+' · '+escape(controlOperation(f))+' · '+requestLink(task.request_id)+'</div>'+
    '<div class="ae-layout"><div class="ae-left"><section class="ae-panel">'+
    (r.due?'<p class="ae-stage-date">На этапе с '+day(r.received)+' · <b class="'+(r.due<controlData.today?'red':'')+'">Срок этапа '+day(r.due)+'</b></p>':'')+
    (analysis?analysisSummary(r,own,cycles.at(-1))+(own?'':issueSummary(r.issues||[])):'<h3>'+(done?'Итог акта':(own?'Ваш шаг · ':'Текущий этап · ')+escape(stepTitle))+'</h3>'+
    (done?'':'<p>'+(own?'Действуете вы · <b>'+escape(controlData.user.name)+'</b>'+(owners.length?' · ':''):'Ответственный · ')+escape(owners.join(', '))+'</p>')+
    reworkSummary(task,cycles)+
    '<div class="ae-grid">'+fact(done?'Решение':'Карта контроля',done?r.decision:'ОК-КРК-'+task.id)+info+'</div>'+
    (r.issues && !['correct','issued'].includes(r.stage)?issueSummary(r.issues,resolved):'')+
    (returned?
      '<div class="ae-note ae-return"><b>Повторный контроль не пройден.</b> Требуется повторно определить мероприятия и корректирующие действия.'+failedMeasurements(task)+'</div>':'')+
    (last?.values.reason?'<div class="ae-note">Замечания · '+escape(last.values.reason)+'</div>':'')+
    (repeatApproval || designRepeat?cycleHistory+'<h4>'+(designRepeat?'Конструкторское решение':'На согласовании')+' · цикл № '+(rounds.length+1)+'</h4>':'')+
    (prior && !review?actEvent(r,prior):'')+
    (last && last.stage!=='inspection' && last!==prior && !done && !(review && last.values.decision) && (Object.keys(last.values).length || last.deputy)?actEvent(r,last):'')+
    (review || (own && r.stage==='estimate' && r.issues?.length) || last?.estimates?'':measureTables(r,false)))+
    (repeatApproval || designRepeat?'':cycleHistory)+
    (done?'<article class="ae-approval"><span class="ae-badge green">Акт утверждён</span>'+
      actField('Утвердил',act.approver || last?.actor || '—')+
      (approvedAt?actField('Дата и время',approvedAt):'')+
      (last?.values.note?actField('Комментарий',last.values.note):'')+'</article>':'')+
    (r.stage==='await_actions'?'<div class="ae-note ae-approval-blocked" role="status">'+
      '<strong>Передача на утверждение заблокирована</strong>'+
      'Контроль пройден. Чтобы передать акт на утверждение, завершите все корректирующие действия.</div>':'')+
    actInputs(task)+'</section><section class="ae-panel"><h3>Блоки акта</h3>'+blocks+'</section></div>'+actMaterials(task,cycles,resolved)+'</div></div>';
}

document.addEventListener('keydown',e=>{
  if (e.key!=='Escape') return;
  const menu=document.querySelector('.ae-returns[open]');
  if (menu) {
    menu.open=false;
    menu.querySelector('summary').focus();
  }
});

function actContext(el) {
  const root=el.closest('[data-act]');
  const task=controlData.tasks.find(t=>t.id===Number(root.dataset.act));
  return {root,task,version:task.act.route.events.length};
}

document.addEventListener('submit',e=>{if(e.target.closest('.ae')) e.preventDefault();});
document.addEventListener('click',async e=>{
  const menu=document.querySelector('.ae-returns[open]');
  if (menu && !menu.querySelector('summary').contains(e.target)) menu.open=false;
  const btn=e.target.closest('.ae[data-act] button');
  if (!btn) return;
  const {root,task,version}=actContext(btn);
  const {tab,next,addPlan}=btn.dataset;
  if (btn.hasAttribute('data-repeat-issue')) {
    const row=btn.closest('.ae-issue');
    row.insertAdjacentHTML('afterend',issueRow({serial:row.querySelector('input').value}));
    row.nextElementSibling.querySelector('textarea').focus();
    return;
  }
  if (btn.hasAttribute('data-add-issue')) {
    const list=root.querySelector('.ae-issue-list');
    list.insertAdjacentHTML('beforeend',issueRow());
    list.lastElementChild.querySelector('input').focus();
    return;
  }
  if (btn.hasAttribute('data-remove-issue')) return btn.closest('.ae-issue').remove();
  if (btn.matches(':disabled')) return;
  if (addPlan) {
    const lines=btn.closest('section').querySelector('.ap-lines');
    lines.insertAdjacentHTML('beforeend',planRow({category:addPlan},true));
    lines.lastElementChild.querySelector('textarea').focus();
    return;
  }
  if (btn.hasAttribute('data-remove-plan')) return btn.closest('.ap-plan').remove();
  if (tab!==undefined) {
    root.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===tab));
    root.querySelectorAll('[data-panel]').forEach(p=>p.hidden=p.dataset.panel!==tab);
    return;
  }
  if (!next && !btn.hasAttribute('data-save-act')) return;
  const form=btn.closest('form') || root.querySelector('.ae-step');
  const fields=Object.fromEntries(new FormData(form));
  if (form.elements.inspector) {
    if (next==='inspection' && !form.reportValidity()) return;
    if (fields.inspector.startsWith('staff:')) {
      fields.directory_assignee=Number(fields.inspector.slice(6));
      delete fields.inspector;
    } else fields.inspector=Number(fields.inspector)||null;
  }
  const specialist=form.querySelector('.ae-tech select');
  if (specialist) {
    if (['tech','design','deputy'].includes(next) && !specialist.value && !task.act.route.options.find(o=>o.target===next).back) {
      specialist.focus();
      return notify(specialist.options[0].textContent,true);
    }
    fields[specialist.name]=Number(specialist.value)||null;
  }
  if (form.querySelector('.ae-estimates') && (!next || next==='deputy')) {
    const key=task.act.route.direction==='ЗРА'?'cost':'resources';
    fields.estimates=[];
    for (const row of form.querySelectorAll('.ae-estimate')) {
      const group=row.querySelector('fieldset');
      if (group.disabled) continue;
      const [value,term]=group.querySelectorAll('textarea,input');
      if (next && (!value.value.trim() || !term.value)) {
        (!value.value.trim()?value:term).focus();
        return notify('Заполните оценку и срок доработки для каждого выбранного мероприятия',true);
      }
      fields.estimates.push({issue:Number(row.dataset.issue),measure:Number(row.dataset.measureIndex),
        [key]:value.value.trim(),term:term.value});
    }
  }
  if (form.querySelector('.ae-issues')) {
    fields.issues=[...form.querySelectorAll('.ae-issue')].map(row=>
      Object.fromEntries([...row.querySelectorAll('[data-field]')].map(el=>[el.dataset.field,el.value.trim()])));
    if (next) {
      const missing=[...form.querySelectorAll('[data-field]')].find(el=>!el.value.trim());
      if (missing) {
        missing.focus();
        return notify('Заполните поле «'+missing.getAttribute('aria-label')+'»',true);
      }
    }
  }
  if (form.querySelector('.finding') && (!next || !task.act.route.options.find(o=>o.target===next).back)) {
    fields.issue_causes=[];
    for (const row of form.querySelectorAll('.finding')) {
      const pick=row.querySelector('select');
      if (next && !pick.value) {
        pick.focus();
        return notify('Выберите код причины для каждого несоответствия',true);
      }
      fields.issue_causes[Number(row.dataset.index)]=pick.value;
    }
  }
  if (form.querySelector('.ap-editor .ap-plans') && (!next || ['designlead','techlead'].includes(next))) {
    fields.plan=[...form.querySelectorAll('[data-plan-row]')].map(row=>({
      category:row.dataset.planRow,description:row.querySelector('textarea').value,
      owner:Number(row.querySelector('select').value),due:row.querySelector('input').value
    }));
    if (fields.plan.length && !fields.decision) {
      form.querySelector('[name=decision]').focus();
      return notify('Сначала выберите решение по акту',true);
    }
    if (next && fields.plan.some(x=>!x.description.trim() || !x.owner || !x.due)) {
      notify('Укажите мероприятие, исполнителя и срок в каждой строке',true);
      return;
    }
  }
  if (next) {
    const option=task.act.route.options.find(o=>o.target===next);
    if (option.fields.includes('reason')) {
      fields.reason=fields.note;
      delete fields.note;
    }
    const missing=option.fields.find(k=>!fields[k]?.trim());
    if (missing) {
      notify('Заполните поле «'+task.act.route.fields[missing]+'»');
      form.querySelector('[name="'+(missing==='reason'?'note':missing)+'"]')?.focus();
      return;
    }
  }
  btn.disabled=true;
  try {
    await postJSON('workflow/'+task.id+'/'+(next?'route':'draft'),{...fields,target:next,version});
    await refresh();
    notify(next?'Этап записан':'Черновик сохранён');
  } catch(err) {notify(err.message,true);}
  finally {btn.disabled=false;}
});

document.addEventListener('change',async e=>{
  const input=e.target;
  if (!input.matches('.ae-upload input') || !input.files.length) return;
  const {root,task,version}=actContext(input);
  const file=input.files[0];
  input.disabled=true;
  try {
    if (!file.size || file.size>10485760) throw new Error('Выберите непустой файл до 10 МБ');
    const content=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(file);
    });
    const measure=Number(input.closest('[data-measure]')?.dataset.measure)||undefined;
    const item=await (await postJSON('workflow/'+task.id+'/material',{name:file.name,content,version,measure})).json();
    if (measure) input.closest('[data-measure]').querySelector('.ap-files').insertAdjacentHTML('beforeend',
      '<a href="/api/workflow/'+task.id+'/material/'+item.id+'" download="'+escape(item.name)+'">'+escape(item.name)+'</a>');
    (task.act.route.files ??= []).push(item);
    root.querySelectorAll('[data-files]').forEach(p=>p.innerHTML=actFiles(task,p.dataset.files==='photo'));
    const count=root.querySelector('[data-tab="'+(item.photo?1:2)+'"] span');
    count.textContent=Number(count.textContent)+1;
    notify('Материал добавлен');
  } catch(err) {notify(err.message,true);}
  finally {input.value='';input.disabled=false;}
});

const planKinds={correction:'Коррекция — устранение несоответствия',corrective:'Корректирующие действия — устранение причины'};

function executorOptions(id,exclude) {
  const groups=new Map();
  for (const p of controlData.executors) {
    if (p.id===exclude) continue;
    const department=p.department || 'Подразделение не указано';
    if (!groups.has(department)) groups.set(department,[]);
    groups.get(department).push('<option value="'+p.id+'" title="'+escape(p.position)+'" '+
      (id===p.id?'selected':'')+'>'+escape(p.name)+'</option>');
  }
  return '<option value="">'+(groups.size?'Выберите исполнителя':'Нет доступных исполнителей')+'</option>'+
    [...groups].sort(([a],[b])=>a.localeCompare(b,'ru')).map(([name,options])=>
      '<optgroup label="'+escape(name)+'">'+options.join('')+'</optgroup>').join('');
}

document.addEventListener('input',e=>{
  if (e.target.matches('.ap-description textarea')) e.target.parentElement.dataset.text=e.target.value;
  if (e.target.matches('.ap-owner select')) e.target.previousElementSibling.textContent=e.target.selectedOptions[0].text;
});

function planRow(row,edit) {
  const description=escape(row.description);
  if (!edit) return '<div class="ap-plan"><div>'+description+'</div><div>'+escape(row.name)+'</div><div>'+day(row.due)+'</div><div>'+escape(row.author)+'</div></div>';
  const name=controlData.executors.find(p=>p.id===row.owner)?.name ||
    (controlData.executors.length?'Выберите исполнителя':'Нет доступных исполнителей');
  return '<div class="ap-plan" data-plan-row="'+row.category+'">'+
    '<div class="ap-description" data-text="'+description+'"><textarea aria-label="Мероприятие" maxlength="3000" placeholder="Что сделать">'+description+'</textarea></div>'+
    '<div class="ap-owner"><span aria-hidden="true">'+escape(name)+'</span><select aria-label="Исполнитель">'+executorOptions(row.owner)+'</select></div>'+
    '<input aria-label="Срок" type="date" value="'+escape(row.due)+'"><small>'+
    escape(controlData.user.name)+'</small><button type="button" class="button secondary" data-remove-plan aria-label="Удалить строку">×</button></div>';
}

function measureTables(route,edit) {
  const existing=route.plan||[];
  const saved=route.draft?.plan || existing.filter(x=>x.stage===route.stage);
  if (!edit && !existing.length) return '';
  return '<div class="ap-plans">'+Object.entries(planKinds).map(([key,title])=>{
    const fixed=existing.filter(x=>x.category===key && (!edit || (route.stage==='design' && x.stage==='tech')));
    return '<section><div class="ap-tools"><h4>'+title+'</h4>'+(edit?'<button type="button" class="button secondary" data-add-plan="'+key+'">+ Строка</button>':'')+'</div>'+
      '<div class="ap-plan ap-label"><b>Мероприятие</b><b>Исполнитель</b><b>Срок</b><b>Автор</b></div>'+
      '<div class="ap-lines">'+fixed.map(x=>planRow(x,false)).join('')+(edit?saved.filter(x=>x.category===key).map(x=>planRow(x,true)).join(''):'')+'</div></section>';
  }).join('')+'</div>';
}
