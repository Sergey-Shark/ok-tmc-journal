'use strict';

const requestStages = {
  draft:['Черновик','neutral'], submitted:['На рассмотрении ОТК','blue'],
  returned:['Возвращена на уточнение','red'], assigning:['Требуется назначить задания','amber'],
  in_progress:['Контроль в работе','blue'],
  awaiting_decision:['Контроль выполнен, ожидается решение по акту','amber'], closed:['Заявка закрыта','green']
};
const requestPrimaryFields = ['product','designation','lot','serial','area','operation','operation_no','mtp','control_no','standard'];
const productionCatalogs = [['area','Участки'],['operation','Производственные операции'],
  ['operation_no','Номера производственных операций']];
const catalogOrder = (a,b)=>a.localeCompare(b,'ru',{numeric:true}) || a.localeCompare(b,'ru');
const formatOperationNumber = number=>number.replace(/^0+(?=[0-9])/,'').padStart(3,'0');
const operationNumbers = value=>String(value ?? '').split(/[,;/\s]+/).filter(part=>/^[0-9]+$/.test(part)).map(formatOperationNumber);

function controlOperationField(name,saved,readOnly=false) {
  const numbers = [...new Set(String(saved ?? '').split(/[,;/\s]+/).filter(part=>/^[0-9]+(?:\.[0-9]+)*$/.test(part))
    .map(part=>part.replace(/^[0-9]+/,formatOperationNumber)))];
  if (numbers.length>1) return '<label>'+taskFields.control_no+'<select name="'+name+'" required>'+
    '<option value="">Выберите один номер из заявки</option>'+numbers.map(number=>'<option>'+escape(number)+'</option>').join('')+
    '</select></label>';
  return textField(taskFields.control_no,name,{value:numbers[0] || '',readOnly:readOnly && numbers.length===1,limit:4000});
}

function requestBadge(stage) {
  const [label,tone] = requestStages[stage];
  return '<span class="badge request-stage '+tone+'">'+label+'</span>';
}

function requestButton(action,label,id='',primary=false) {
  return '<button type="button" class="button '+(primary?'primary':'secondary')+'" data-request-action="'+
    action+'" data-request-id="'+id+'">'+label+'</button>';
}

function requestReport() {
  if (!data.shared) return reportCard('Заявки на контроль','Заявки оформляются в общей базе',
    empty('Для работы с заявками нужны именные учётные записи'));
  if (!controlData.user) return '<div class="loading">Загрузка заявок…</div>';
  const id = Number(location.hash.split('/')[1]);
  const selected = controlData.requests.find(request=>request.id===id);
  if (selected) return requestDetail(selected);
  return isSupplyViewer() ? masterDesk() : controlRequestRegistry(controlData.requests);
}

function masterDesk() {
  const requests = controlData.requests.filter(item=>item.owner===controlData.user.id).sort((a,b)=>
    Number(b.stage==='returned') - Number(a.stage==='returned') || b.id-a.id);
  return '<h2>Мои заявки</h2>'+controlRequestRegistry(requests,true);
}

function requestDetail(request) {
  const {id,owner,author,due,stage,state,note,review_note,items} = request;
  const master = isSupplyViewer();
  const manager = canControl('engineer','head');
  const editable = ((isShopMaster() && owner===controlData.user.id) || canControl()) && ['draft','returned'].includes(state);
  const canAssign = manager && state==='accepted' && stage!=='closed';
  const actions = (editable ? requestButton('edit','Открыть форму заявки',id,true) : '') +
    (manager && state==='submitted' ? requestButton('return','Вернуть на уточнение',id) +
      requestButton('accept','Принять в ОТК',id,true) : '');
  const since = request.created.slice(0,10);
  const relatedTasks = controlData.tasks.filter(task=>task.request_id===id);
  const related = groupBy(relatedTasks,task=>task.item_id);
  const openActs = relatedTasks.filter(task=>task.act && task.act.status!=='approved').length;
  const needsAct = request.needs_act_count;
  const approvedActs = relatedTasks.filter(task=>task.act?.status==='approved').length;
  const areas = [...new Set(items.map(item=>item.fields.area).filter(Boolean))].join(' · ');
  const positionLinks = items.map((item,index)=>[
    '<a class="text-button" href="#request-risk-'+item.id+'" data-request-risk-link="'+item.id+'">'+escape((index+1)+'. '+item.fields.product)+'</a>',
    escape(item.fields.designation || '—'),escape(item.fields.lot || item.fields.serial || '—'),
    escape(controlOperation(item.fields)),escape(item.fields.control_no || '—'),escape(item.fields.standard || '—'),fmt(item.quantity)+' шт.',
    ...(master ? [(related.get(item.id) || []).map(task=>resultLink(task.id)).join(' ') || '—'] : [
      (related.get(item.id) || []).map(task=>taskLink(task.id)).join(' ') || '—',
      canAssign ? requestButton('assign','Создать задание',item.id,true) : '—'])
  ]);
  const risks = items.map((item,index)=>{
    const fields = item.fields;
    const productOnly = {...fields,operation:'',operation_no:''};
    return '<details id="request-risk-'+item.id+'" class="request-risk-position"'+(index===0?' open':'')+'><summary>'+
      escape((index+1)+'. '+fields.product+' · '+controlOperation(fields))+'</summary>'+
      operationRisk(fields,null,{until:since,history:true})+
      (fields.operation || fields.operation_no ?
        '<details class="request-risk-all"><summary>Все операции по номенклатуре</summary>'+
        operationRisk(productOnly,null,{until:since,history:true})+'</details>' : '')+'</details>';
  }).join('');
  return '<div class="report-switch"><a class="button secondary" href="'+
    (master || (isShopMaster() && owner===controlData.user.id)?'#desk">← Мои заявки':'#requests">← Все заявки')+'</a></div>'+
    reportCard('Заявка № '+id,day(since),'<div class="request-overview">'+
      '<div><h3>'+escape(areas || 'Производственный участок')+'</h3>'+requestBadge(stage)+
        '<small class="control-sub">Следующий шаг</small><b>'+escape(requestNext(request))+'</b></div>'+
      '<div><h3>Реквизиты заявки</h3><dl class="task-fields"><div><dt>Заявитель</dt><dd>'+escape(author)+
        '</dd></div><div><dt>Срок контроля</dt><dd>'+day(due)+'</dd></div></dl></div>'+
      '<div><h3>Комментарий к проверке</h3><p>'+escape(note || '—')+'</p>'+
        (review_note && state==='returned'?'<p><b>Комментарий ОТК</b> '+escape(review_note)+'</p>':'')+'</div></div>',
      actions?'<div class="actions">'+actions+'</div>':'')+
    reportCard('Риски по номенклатуре','История проверок до даты заявки',risks)+
    '<div class="request-route control-route">'+[
      ['Позиции',fmt(items.length)],['Задания ОТК',fmt(request.task_count)],
      ['Карты контроля',fmt(request.card_count)+' из '+fmt(request.task_count)],
      ['Акты ОК',fmt(openActs)+' в работе · '+fmt(approvedActs)+' утверждено'+(needsAct?' · требуется '+fmt(needsAct):'')]
    ].map(([label,value])=>'<span>'+label+'<b>'+value+'</b></span>').join('')+'</div>'+
    reportCard('Позиции на проверку','',reportTable(['Продукция','Обозначение','Партия','Производственная операция',
      taskFields.control_no,taskFields.standard,'Предъявлено',
      ...(master?['Результаты контроля']:['Задания','Назначение'])],positionLinks))+
    (master ? reportCard('Акты по заявке','',reportTable(['Акт','Дата','Продукция','Этап'],relatedTasks.filter(task=>task.act).map(task=>[
      actLink(task),day(task.act.issued),escape(task.fields.product),escape(controlActStage(task).label)
    ]))) : reportCard('Задания по заявке','',reportTable(['Задание','Контролёр','Срок','Этап','Карта','Акт ОК'],relatedTasks.map(task=>[
      taskLink(task.id),escape(task.assignee_name),day(task.due),outcome(controlStatus(task)),
      task.card ? resultLink(task.id) : '—',actLink(task)
    ]))));
}

document.querySelector('#main').addEventListener('click',event=>{
  const link = event.target.closest('[data-request-risk-link]');
  if (!link) return;
  event.preventDefault();
  const risk = document.getElementById('request-risk-'+link.dataset.requestRiskLink);
  if (!risk) return;
  risk.open = true;
  risk.scrollIntoView({block:'start'});
  risk.querySelector('summary').focus({preventScroll:true});
});

function requestPosition(index,item) {
  const field = key=>{
    const saved = item?.fields[key] || '';
    const savedNumbers = key==='operation_no' ? [...new Set(operationNumbers(saved))] : [];
    const value = key==='operation_no' ? (savedNumbers.length===1 ? savedNumbers[0] : '') : saved;
    const name = key+'-'+index;
    if (key==='control_no') return controlOperationField(name,saved);
    if (!productionCatalogs.some(([group])=>group===key)) return textField(taskFields[key],name,
      {required:key==='product',value,limit:4000,type:key==='instructions'?'textarea':'text'});
    const values = [...new Set([...(data.production_catalog?.[key] || []),...savedNumbers,value])].filter(Boolean).sort(catalogOrder);
    const separate = savedNumbers.length>1;
    return '<label>'+taskFields[key]+'<select name="'+name+'"'+(separate?' required':'')+'><option value="">'+
      (separate?'Выберите один номер из '+escape(savedNumbers.join(', ')):values.length?'Выберите значение':'Справочник пока пуст')+'</option>'+values.map(option=>
      '<option value="'+escape(option)+'"'+(option===value?' selected':'')+'>'+escape(option)+'</option>').join('')+'</select></label>';
  };
  return '<fieldset class="measurement-line entry-section" data-request-position="'+index+'"><legend>Позиция</legend>'+
    '<div class="form-grid">'+requestPrimaryFields.map(field).join('')+
    textField('Количество предъявлено, шт.','quantity-'+index,{type:'number',required:true,min:1,value:item?.quantity || ''})+
    '</div><details class="form-details"><summary>Дополнительные реквизиты</summary><div class="form-grid">'+
    Object.keys(taskFields).filter(key=>!requestPrimaryFields.includes(key)).map(field).join('')+'</div></details>'+
    '<div data-request-risk>'+operationRisk(item?.fields || {})+'</div>'+
    '<button type="button" class="button secondary" data-remove-position>Удалить позицию</button></fieldset>';
}

function openRequestForm(request) {
  const items = request?.items || [null];
  let index = items.length;
  auxiliaryDialog(request ? 'Заявка № '+request.id : 'Новая заявка на контроль',
    '<div class="entry-form">'+
    entrySection('Реквизиты заявки','identity',
      textField('Срок контроля','due',{type:'date',required:true,value:request?.due || controlData.today})+
      textField('Примечание к заявке','note',{type:'textarea',limit:3000,value:request?.note || ''}))+
    '<div id="request-positions">'+items.map((item,index)=>requestPosition(index,item)).join('')+'</div>'+
    '<button type="button" class="button secondary" id="request-add-position">Добавить позицию</button></div>',
    async (form,action)=>{
      const positions = [...$('#request-positions').querySelectorAll('fieldset')].map(position=>{
        const suffix = '-'+position.dataset.requestPosition;
        const fields = Object.fromEntries(Object.keys(taskFields).map(key=>[key,form.get(key+suffix)]));
        return {...fields,quantity:Number(form.get('quantity'+suffix))};
      });
      const path = 'workflow/request/'+(request ? request.id+'/' : '')+(action==='draft'?'save':'submit');
      const result = await (await postJSON(path,{items:positions,note:form.get('note'),due:form.get('due')})).json();
      location.hash = 'requests/'+result.id;
    },{submitLabel:'Подать заявку',secondarySubmit:'Сохранить черновик'});
  const positions = $('#request-positions');
  const add = $('#request-add-position');
  function updateButtons() {
    const buttons = [...positions.querySelectorAll('[data-remove-position]')];
    add.disabled = buttons.length>=30;
    for (const button of buttons) button.disabled = buttons.length===1;
  }
  positions.oninput = event=>{
    const position = event.target.closest('[data-request-position]');
    if (!position || !/^(product|designation|operation|operation_no)-\d+$/.test(event.target.name)) return;
    const index = position.dataset.requestPosition;
    const fields = Object.fromEntries(['product','designation','operation','operation_no'].map(key=>[
      key,position.querySelector('[name="'+key+'-'+index+'"]').value
    ]));
    position.querySelector('[data-request-risk]').innerHTML = operationRisk(fields);
  };
  positions.onclick = event=>{
    const button = event.target.closest('[data-remove-position]');
    if (!button || button.disabled) return;
    button.closest('fieldset').remove();
    updateButtons();
  };
  add.onclick = ()=>{
    positions.insertAdjacentHTML('beforeend',requestPosition(index++));
    updateButtons();
    positions.lastElementChild.querySelector('input').focus();
  };
  updateButtons();
}

function inspectorChoices(selected='',repeat=false) {
  const inspectors = controlData.employees.filter(person=>person.role==='inspector');
  const nameKey = name=>normalize(name).replace(/\s+/g,' ');
  const existing = new Set(inspectors.map(person=>nameKey(person.name)));
  const directory = (data.staff_directory || []).find(group=>group.key==='otk')?.people || [];
  const staff = directory.filter(person=>!existing.has(nameKey(person.name)))
    .filter(person=>!repeat || !person.position.trim() || /(^|\s)контрол[её]р(\s|$)/i.test(person.position))
    .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  function group(label,people,prefix='') {
    if (!people.length) return '';
    return '<optgroup label="'+label+'">'+people.map(person=>{
      const value=prefix+person.id;
      return '<option value="'+value+'"'+(String(selected)===value?' selected':'')+'>'+escape(person.name)+'</option>';
    }).join('')+'</optgroup>';
  }
  return {
    options:group('Контролёры с учётной записью',inspectors)+group('Справочник «Сотрудники ОТК»',staff,'staff:'),
    hint:staff.length?'<small class="control-sub">Сотрудник увидит задания после создания учётной записи ОК.</small>':''
  };
}

function requestAssigneeSelect() {
  const {options,hint}=inspectorChoices();
  return '<label>Назначить контролёра<select name="assignee" required><option value="">Выберите сотрудника</option>'+
    options+'</select>'+hint+'</label>';
}

function assignRequestTask(itemId) {
  const request = controlData.requests.find(request=>request.items.some(item=>item.id===itemId));
  const item = request?.items.find(item=>item.id===itemId);
  if (!item) return;
  const fields = item.fields;
  auxiliaryDialog('Новое задание из заявки № '+request.id,'<div class="entry-form"><p class="entry-task">'+
    escape([fields.product,fields.designation,fields.operation,fields.operation_no && '№ '+fields.operation_no].filter(Boolean).join(' · '))+
    ' · Предъявлено '+fmt(item.quantity)+' шт.</p>'+
    operationRisk(fields)+
    entrySection('Исполнитель и условия контроля','control',
      requestAssigneeSelect()+
      textField('Срок','due',{type:'date',required:true,value:request.due})+
      textField('Проверить, шт.','check_quantity',{type:'number',required:true,min:1,max:item.quantity,value:item.quantity})+
      controlOperationField('control_no',fields.control_no,true)+
      textField(taskFields.standard,'standard',{value:fields.standard,readOnly:Boolean(fields.standard),limit:4000})+
      textField(taskFields.instructions,'instructions',{type:'textarea',value:fields.instructions,limit:4000}))+'</div>',
    async form=>{
      const {assignee,...values} = Object.fromEntries(form);
      const recipient = assignee.startsWith('staff:') ? {directory_assignee:Number(assignee.slice(6))} : {assignee:Number(assignee)};
      await postJSON('workflow/task',{...values,...recipient,item:itemId,
        check_quantity:Number(values.check_quantity)});
    },{submitLabel:'Назначить задание'});
}

async function handleRequest(action,id) {
  const request = controlData.requests.find(request=>request.id===id);
  if (action==='new') { openRequestForm(); return; }
  if (action==='assign') { assignRequestTask(id); return; }
  if (!request) return;
  if (action==='edit') { openRequestForm(request); return; }
  if (action==='return') {
    auxiliaryDialog('Вернуть заявку № '+id+' на уточнение',
      textField('Что необходимо уточнить','review_note',{type:'textarea',required:true,limit:3000}),
      form=>postJSON('workflow/request/'+id+'/return',Object.fromEntries(form)),{submitLabel:'Вернуть заявку'});
    return;
  }
  if (action==='accept') {
    await postJSON('workflow/request/'+id+'/accept',{});
    await refresh();
    notify('Заявка принята в ОТК');
  }
}

function operationProfile(fields) {
  return {
    designation:normalize(fields.designation),product:normalize(fields.product),operation:normalize(fields.operation),
    opNos:operationNumbers(fields.operation_no)
  };
}

function matchesOperation({designation,product,operation,opNos},fields) {
  return (designation ? normalize(fields.designation)===designation : normalize(fields.product)===product) &&
    (!operation || normalize(fields.operation)===operation) &&
    (!opNos.length || operationNumbers(fields.operation_no).some(number=>opNos.includes(number)));
}

function issueHistory(records,task) {
  const sources=new Map(controlData.tasks.filter(t=>t.entry && t.card).map(t=>[t.entry,t]));
  const repeat=task.repeat;
  const current=new Set(repeat?.issues.map(x=>x.index));
  const sorted=[...records].sort(newestFirst);
  const primary=sorted.filter(row=>sources.get(row.id)?.id===repeat?.parent && repeat);
  const others=sorted.filter(row=>!primary.includes(row));
  const render=row=>{
    const source=sources.get(row.id);
    const card=source?.card;
    const items=card?.findings ? card.findings.filter(x=>!x.ok) : source?.act?.route?.issues;
    const ref=source?resultLink(source.id):escape(row.values[16] || 'Запись № '+row.values[0]);
    const line=(label,description,active=false)=>'<div class="risk-item'+(active?' risk-current':'')+'">'+
      '<div><b>'+escape(label)+'</b>'+(active?'<small>'+(task.card?'Повторный контроль по этому заданию':'Сейчас на повторном контроле')+'</small>':'')+'</div>'+
      '<div>'+escape(description)+'</div><div>'+ref+'<small>'+day(row.values[1])+'</small></div></div>';
    if (items?.length) return items.map((x,i)=>line('Изделие № '+x.serial,
      [x.defect,x.description,x.cause && 'Причина · '+x.cause,x.fact?'Факт · '+x.fact:primaryReadings(card,x.serial).map(m=>[m.parameter,'Факт · '+m.fact].filter(Boolean).join(' · ')).join(' · ')].filter(Boolean).join(' · '),
      source.id===repeat?.parent && current.has(i))).join('');
    const parts=[...new Set((card?.measurements || []).map(m=>m.np_parts).filter(Boolean))];
    const label=parts.length?'Негодные изделия · '+parts.join(', '):
      row.values[5]?'Изделие / серия · '+row.values[5]:'Номер изделия не указан';
    return line(label,row.values[45] || row.defects.join(', ') || 'Нет описания');
  };
  const count=Math.max(0,5-primary.length);
  const rest=others.slice(count);
  return '<h4>Несоответствия по изделиям</h4>'+primary.concat(others.slice(0,count)).map(render).join('')+
    (rest.length?'<details><summary>Ещё записей · '+fmt(rest.length)+'</summary>'+rest.map(render).join('')+'</details>':'');
}

function operationRisk(fields,exclude=null,{until='',history=false,fullHistory=false,assignment=null}={}) {
  const profile = operationProfile(fields);
  const {designation,product,operation,opNos} = profile;
  if (!(product || designation) || (!history && !operation && !opNos.length)) return '<section class="operation-risk"><h3>История несоответствий</h3>'+
    '<p>Укажите деталь и производственную операцию для поиска в реестре.</p></section>';
  const matches = rows.filter(({id,values:v})=>id!==exclude &&
    (until ? v[1] && v[1]<until : !controlData.today || v[1]<=controlData.today) &&
    matchesOperation(profile,{designation:v[4],product:v[2],operation:v[12],operation_no:v[13]}));
  const matchedBy = [designation ? 'обозначение' : 'наименование',operation && 'операция',opNos.length && '№ операции'].filter(Boolean).join(' · ');
  const caption = 'Совпадение по полям: '+matchedBy+(until?' · до '+day(until):controlData.today?' · реестр по '+day(controlData.today):'');
  let content = '<p>Предыдущих проверок с такими реквизитами в реестре нет.</p>';
  if (matches.length) {
    const issues = matches.filter(row=>number(row.values[20])>0);
    const checked = matches.reduce((sum,row)=>sum+number(row.values[19]),0);
    const np = issues.reduce((sum,row)=>sum+number(row.values[20]),0);
    const summary = '<div class="operation-risk-metrics"><span>Проверок изделий <b>'+fmt(checked)+'</b></span>'+
      '<span>Из них с НП <b>'+fmt(np)+'</b></span><span>Записей с НП <b>'+fmt(issues.length)+' из '+fmt(matches.length)+'</b></span></div>';
    const cards=new Map(controlData.tasks.filter(t=>t.entry && t.card).map(t=>[t.entry,t]));
    const kinds = (field,key,title)=>{
      const counts = new Map();
      for (const row of issues) {
        const codes = row[field].filter(code=>code!=='-' && code!=='—');
        if (!codes.length) {
          const source=cards.get(row.id);
          const items=source?.card.findings?.filter(x=>!x.ok) || source?.act?.route?.issues || [];
          codes.push(...new Set(items.map(x=>x[field==='defects'?'defect':'cause']).filter(Boolean)));
        }
        for (const code of codes.length ? codes : ['Без кода']) counts.set(code,(counts.get(code) || 0)+1);
      }
      return '<div><h4>'+title+'</h4><ul>'+[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0],'ru',{numeric:true}))
        .map(([code,n])=>'<li><span><b>'+escape(code)+'</b>'+
          (data[key]?.[code]?' · '+escape(data[key][code]):'')+'</span><b>'+fmt(n)+'</b></li>').join('')+'</ul></div>';
    };
    content = summary+(assignment && issues.length?issueHistory(issues,assignment):'')+(issues.length ? '<div class="operation-risk-types">'+
      kinds('defects','Код дефекта НП','Виды дефектов')+kinds('causes','Код причины НП','Причины')+
      '</div><p>Числа рядом с кодами показывают количество записей. В одной записи может быть несколько кодов.</p>' :
      '<p>В найденных записях несоответствий нет.</p>');
    if (history) {
      const sorted = [...matches].sort(newestFirst);
      const latest = fullHistory ? sorted : sorted.slice(0,20);
      const documents = controlData.user?.role==='engineer' ? new Map(controlData.tasks.filter(task=>task.entry && task.card)
        .map(task=>[task.entry,task])) : null;
      const caption = 'Предыдущие проверки · '+fmt(matches.length)+
        (matches.length>latest.length?' · показаны последние '+latest.length:'');
      const table = reportTable(['Дата',...(isSupplyViewer()?[]:['Партия']),'Операция','Проверено','НП','Коды','Что выявлено',
          ...(documents?['Документы ОТК']:[])],latest.map(row=>{
          const task = documents?.get(row.id);
          return [day(row.values[1]),...(isSupplyViewer()?[]:[escape(row.values[10] || row.values[5] || '—')]),
            escape([row.values[13],row.values[12]].filter(Boolean).join(' · ') || '—'),
            fmt(number(row.values[19])),fmt(number(row.values[20])),escape(row.defects.join(', ') || '—'),escape(row.values[45] || '—'),
            ...(documents?[task ? resultLink(task.id)+(task.act?' '+actLink(task):'') : '—']:[])];
        }));
      content += fullHistory ? '<h4>'+caption+'</h4>'+table :
        '<details class="request-risk-all"><summary>'+caption+'</summary>'+table+'</details>';
    }
  }
  if (assignment?.repeat && !history) return '<details class="operation-risk"><summary>История несоответствий по операции</summary><p>'+caption+
    '</p><p>Повторные проверки одного изделия учитываются отдельно.</p>'+content+'</details>';
  return '<section class="operation-risk"><h3>История несоответствий</h3><p>'+caption+'</p>'+content+'</section>';
}
