'use strict';

const requestStages = {
  draft:['Черновик','neutral'], submitted:['На рассмотрении ОТК','blue'],
  returned:['Возвращена на уточнение','red'], assigning:['Требуется назначить задания','amber'],
  in_progress:['Контроль в работе','blue'],
  awaiting_decision:['Контроль выполнен, ожидается решение по акту','amber'], closed:['Заявка закрыта','green']
};
const requestPrimaryFields = ['product','designation','lot','serial','area','operation','operation_no','mtp'];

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
  return reportCard('Реестр заявок',fmt(controlData.requests.length)+' · новые сверху',
    reportTable(['Заявка','ТМЦ','Постановщик','Срок','Оформлено карт / заданий','Статус'],controlData.requests.map(request=>[
      '<a class="text-button" href="#requests/'+request.id+'">№ '+request.id+'</a>',
      escape(request.items.map(item=>item.fields.product).join(' · ')),
      escape(request.author),day(request.due),request.card_count+' / '+request.task_count,requestBadge(request.stage)
    ])),canControl('planner') ? requestButton('new','Создать заявку','',true) : '');
}

function requestDetail(request) {
  const {id,owner,author,due,stage,state,note,review_note,items} = request;
  const manager = canControl('engineer','head');
  const editable = (owner===controlData.user.id || canControl()) && ['draft','returned'].includes(state);
  const canAssign = manager && state==='accepted' && stage!=='closed';
  const actions = (editable ? requestButton('edit','Открыть форму заявки',id,true) : '') +
    (manager && state==='submitted' ? requestButton('return','Вернуть на уточнение',id) +
      requestButton('accept','Принять в ОТК',id,true) : '');
  const related = groupBy(controlData.tasks.filter(task=>task.request_id===id),task=>task.item_id);
  const positions = items.map((item,index)=>{
    const fields = item.fields;
    const tasks = related.get(item.id) || [];
    const subtitle = [fields.designation,fields.lot && 'Партия '+fields.lot,fields.serial && 'Серия '+fields.serial,
      fields.area,fields.operation,fields.operation_no && 'Операция № '+fields.operation_no,fmt(item.quantity)+' шт.'].filter(Boolean).join(' · ');
    return reportCard((index+1)+'. '+escape(fields.product),escape(subtitle),operationRisk(fields)+
      (tasks.length ? reportTable(['Задание','Контролёр','Объём контроля','Срок','Этап','Акт ОК'],tasks.map(task=>[
        '<a class="text-button" href="#workflow/'+task.id+'">№ '+task.id+'</a>',escape(task.assignee_name),
        fmt(task.check_quantity)+' шт.',day(task.due),outcome(controlStatus(task)),
        task.act ? '<a class="text-button" href="#workflow/'+task.id+'/act">'+escape(task.act.number)+'</a>'+
          (task.act.decision?' · '+outcome(task.act.decision):'') : '—'
      ])) : empty('Задания по позиции ещё не назначены')),
      canAssign ? requestButton('assign','Создать задание',item.id,true) : '');
  }).join('');
  return '<div class="report-switch"><a class="button secondary" href="#requests">К списку заявок</a></div>'+
    reportCard('Заявка № '+id,escape(author)+' · Срок '+day(due),
      requestBadge(stage) + (note?'<p class="request-note">'+escape(note)+'</p>':'')+
      (review_note && state==='returned'?'<p class="request-note"><b>Комментарий ОТК</b> '+escape(review_note)+'</p>':''),actions?'<div class="actions">'+actions+'</div>':'')+positions;
}

function requestPosition(index,item) {
  const field = key=>textField(taskFields[key],key+'-'+index,
    {required:key==='product',value:item?.fields[key] || '',limit:4000,type:key==='instructions'?'textarea':'text'});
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
      employeeSelect('Назначить контролёра','assignee',person=>person.role==='inspector')+
      textField('Срок','due',{type:'date',required:true,value:request.due})+
      textField('Проверить, шт.','check_quantity',{type:'number',required:true,min:1,max:item.quantity,value:item.quantity})+
      textField(taskFields.control_no,'control_no',{value:fields.control_no})+
      textField(taskFields.standard,'standard',{value:fields.standard})+
      textField(taskFields.instructions,'instructions',{type:'textarea',value:fields.instructions,limit:4000}))+'</div>',
    async form=>{
      const values = Object.fromEntries(form);
      await postJSON('workflow/task',{...values,item:itemId,assignee:Number(values.assignee),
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

function operationRisk(fields,exclude=null) {
  const designation = normalize(fields.designation);
  const product = normalize(fields.product);
  const operation = normalize(fields.operation);
  const operationNumber = value=>normalize(value).replace(/^0+(?=\d+$)/,'');
  const opNo = operationNumber(fields.operation_no);
  if (!(product || designation) || !(operation || opNo)) return '<section class="operation-risk"><h3>История несоответствий</h3>'+
    '<p>Укажите деталь и производственную операцию для поиска в журнале.</p></section>';
  const matches = rows.filter(({id,values:v})=>id!==exclude &&
    (!controlData.today || v[1]<=controlData.today) &&
    (designation ? normalize(v[4])===designation : normalize(v[2])===product) &&
    (!operation || normalize(v[12])===operation) && (!opNo || operationNumber(v[13])===opNo));
  const matchedBy = [designation ? 'обозначение' : 'наименование',operation && 'операция',opNo && '№ операции'].filter(Boolean).join(' · ');
  const caption = 'Совпадение по полям: '+matchedBy+(controlData.today?' · журнал по '+day(controlData.today):'');
  let content = '<p>По этой детали и операции в журнале нет записей.</p>';
  if (matches.length) {
    const issues = matches.filter(row=>number(row.values[20])>0);
    const checked = matches.reduce((sum,row)=>sum+number(row.values[19]),0);
    const np = issues.reduce((sum,row)=>sum+number(row.values[20]),0);
    const summary = '<div class="operation-risk-metrics"><span>Проверено <b>'+fmt(checked)+' шт.</b></span>'+
      '<span>Выявлено НП <b>'+fmt(np)+' шт.</b></span><span>Записей с НП <b>'+fmt(issues.length)+' из '+fmt(matches.length)+'</b></span></div>';
    const kinds = (field,key,title)=>{
      const counts = new Map();
      for (const row of issues) {
        const codes = row[field].filter(code=>code!=='-' && code!=='—');
        for (const code of codes.length ? codes : ['Без кода']) counts.set(code,(counts.get(code) || 0)+1);
      }
      return '<div><h4>'+title+'</h4><ul>'+[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0],'ru',{numeric:true}))
        .map(([code,n])=>'<li><span><b>'+escape(code)+'</b>'+
          (data[key]?.[code]?' · '+escape(data[key][code]):'')+'</span><b>'+fmt(n)+'</b></li>').join('')+'</ul></div>';
    };
    content = summary+(issues.length ? '<div class="operation-risk-types">'+
      kinds('defects','Код дефекта НП','Виды дефектов')+kinds('causes','Код причины НП','Причины')+
      '</div><p>Числа рядом с кодами показывают количество записей. В одной записи может быть несколько кодов.</p>' :
      '<p>В найденных записях несоответствий нет.</p>');
  }
  return '<section class="operation-risk"><h3>История несоответствий</h3><p>'+caption+'</p>'+content+'</section>';
}
