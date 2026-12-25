'use strict';

const journalCompact = [
  {fields:[1],width:7,label:'Дата контроля'},
  {fields:[2,4],width:17.5,label:'Наименование ТМЦ'},
  {fields:[48],width:10,label:'Проект'},
  {fields:[17],width:7,label:'Участок'},
  {fields:[12],width:10,label:'Операция'},
  {fields:[10],width:7,label:'Партия'},
  {fields:[18,19,20],width:10,label:'Партия / проверено / НП'},
  {fields:[43],width:10.5,label:'Заключение'},
  {fields:[44,47],width:13,label:'Акт, статус и решение'},
  {fields:[46],width:8,label:'Контролёр'}
];
const journalTextFields = new Set([2,3,4,11,45,48,49,50]);
const journalResultColors = new Map([
  [43, {'соответствует':'admit','не соответствует':'reject'}],
  [47, {'допустить':'admit','брак':'reject','доработать':'rework',
    'на согласовании':'pending','решение факультативно':'optional'}]
]);
const journalFilters = new Map();
let journalSort = [1,-1];
let journalAllFields = false;

function journalConclusion(value) {
  return normalize(value)==='несоответствует'?'Не соответствует':value;
}

// Only a control card's entry identifies its journal row. Imported numbers can overlap.
function journalActs() {
  const links=new Map();
  if (!data.shared) return links;
  const tasks=new Map(controlData.tasks.map(task=>[task.id,task]));
  for (const task of tasks.values()) {
    if (!task.entry) continue;
    const parent=task.repeat?tasks.get(task.repeat.parent):task;
    if (!parent?.act) continue;
    const {act}=parent;
    const cycle=(act.route?.rechecks || []).findIndex(check=>check.task===task.id)+1;
    const kind=task.repeat?'Повторный контроль'+(cycle?' · Цикл № '+cycle:''):'Первичный контроль';
    const approved=act.status==='approved';
    const status=approved?'Утверждён':act.route?.stage==='final'?'На утверждении':'В работе';
    links.set(task.entry,{id:parent.id,number:act.number,kind,status,approved,decision:act.route?.decision || act.decision || ''});
  }
  return links;
}

function journalRow(row,links) {
  const act=links.get(row.id);
  if (!act && journalConclusion(row.values[43])===row.values[43]) return row;
  const values=row.values.slice();
  values[43]=journalConclusion(values[43]);
  if (act) {
    values[44]=act.number;
    values[47]=act.decision;
  }
  const search=normalize([...values,act?.kind,act?.status].join(' '));
  return {...row,values,act,search};
}

function journalStatus(act) {
  return '<span class="journal-badge journal-'+(act.approved?'admit':'pending')+'">'+act.status+'</span>';
}

function journalValue(values,col) {
  return col===1 ? (values[col] ? day(values[col]) : '') : String(values[col] ?? '');
}

function journalSelection(records) {
  const query = normalize(journalConclusion(filters.q));
  const active = [...journalFilters];
  const items = records.filter(row=>(!query || row.search.includes(query)) &&
    active.every(([col,wanted])=>wanted.has(journalValue(row.values,col))));
  if (journalSort) {
    const [col,direction] = journalSort;
    items.sort((a,b)=>{
      const first = a.values[col] ?? '';
      const second = b.values[col] ?? '';
      if (first==='' || second==='') return Number(first==='') - Number(second==='');
      const delta = numeric.has(col) ? number(first)-number(second) :
        String(first).localeCompare(String(second),'ru',{numeric:true});
      return direction*delta;
    });
  }
  return items;
}

function journalBadge(col,value) {
  if (!value) return '—';
  const tone = journalResultColors.get(col)[normalize(value)];
  return '<span class="journal-badge'+(typeof tone==='string'?' journal-'+tone:'')+'">'+escape(value)+'</span>';
}

function journalCell({fields},row) {
  const [col] = fields;
  const value = journalValue(row.values,col);
  if (!journalAllFields && col===18) {
    return '<span class="journal-counts">'+fields.map(index=>{
      const amount = index===20 ? number(row.values[index]) : journalValue(row.values,index);
      return '<b'+(index===20 && amount>0?' class="journal-np"':'')+'>'+escape(amount || (index===20?'0':'—'))+'</b>';
    }).join('<span aria-hidden="true"> / </span>')+'</span>';
  }
  if (row.act && col===43) return journalBadge(col,value)+'<small>'+escape(row.act.kind)+'</small>';
  if (row.act && col===44) {
    const {act}=row;
    return '<div class="journal-act-info">'+controlLink('controlActs/'+act.id,act.number)+journalStatus(act)+
      (journalAllFields?'':'<span>Решение · '+journalBadge(47,act.decision)+'</span>')+'</div>';
  }
  if (!journalAllFields && col===44) {
    const decision = journalValue(row.values,47);
    return value || decision ? '<span class="journal-act">'+(value?'<b>'+escape(value)+'</b>':'')+
      (decision?journalBadge(47,decision):'')+'</span>' : '—';
  }
  if (col===2 || (journalAllFields && col===0)) {
    const designation = !journalAllFields && journalValue(row.values,4);
    return '<button class="journal-record-link" data-edit="'+row.id+'" title="Открыть запись">'+escape(value || 'Открыть')+
      '</button>'+(designation?'<small>'+escape(designation)+'</small>':'');
  }
  return journalResultColors.has(col) ? journalBadge(col,value) : escape(value || '—');
}

function journalFilterButton(col,label) {
  const active = journalFilters.get(col);
  const title = data.headers[col];
  const sorted = journalSort?.[0]===col;
  return '<button type="button" class="journal-filter-button'+(active?' enabled':'')+'" data-journal-filter="'+col+
    '" aria-label="Фильтр: '+escape(title)+'" title="'+escape(title)+'">'+
    (active ? fmt(active.size)+' выбрано' : escape(label || 'Все'))+
    (sorted ? '<span aria-hidden="true">'+(journalSort[1]===1?'↑':'↓')+'</span>' : icon('filter'))+'</button>';
}

function journalSheet(items) {
  const columns = journalAllFields ? data.headers.slice(0,54).map((label,col)=>({
    fields:[col],label,width:journalTextFields.has(col)?210:(col>=21 && col<=42?112:145)
  })) : journalCompact;
  const filterLabels = {2:'ТМЦ',4:'Обозн.',18:'Партия',19:'Пров.',20:'НП',44:'№ акта',47:'Решение'};
  const headers = columns.map(({fields,label})=>{
    const sorted = fields.includes(journalSort?.[0]);
    return '<th scope="col"'+(sorted?' aria-sort="'+(journalSort[1]===1?'ascending':'descending')+'"':'')+
      '>'+escape(label)+'</th>';
  }).join('');
  const headerFilters = columns.map(({fields})=>'<td><div class="journal-filters">'+fields.map(col=>
    journalFilterButton(col,fields.length>1 ? filterLabels[col] : '')).join('')+'</div></td>').join('');
  const body = items.map(row=>{
    const conclusion = normalize(row.values[43]);
    const tone = conclusion==='не соответствует' || number(row.values[20])>0 ? 'issue' :
      conclusion==='соответствует' ? 'passed' : '';
    return '<tr class="'+tone+'" data-journal-record="'+row.id+'">'+columns.map(column=>{
      const col = column.fields[0];
      const text = journalValue(row.values,col);
      return '<td'+(journalTextFields.has(col)?' class="journal-text"':'')+' title="'+escape(text)+'">'+journalCell(column,row)+'</td>';
    }).join('')+'</tr>';
  }).join('');
  const width = columns.reduce((sum,column)=>sum+column.width,0);
  return '<div class="journal-sheet" tabindex="0" role="region" aria-label="Таблица реестра качества продукции">'+
    '<table class="'+(journalAllFields?'journal-wide':'journal-compact')+
    '"'+(journalAllFields?' style="width:'+width+'px"':'')+'><colgroup>'+
    columns.map(({width})=>'<col style="width:'+width+(journalAllFields?'px':'%')+'">').join('')+'</colgroup>'+
    '<thead><tr>'+headers+'</tr><tr class="journal-filter-row">'+headerFilters+'</tr></thead>'+
    '<tbody>'+body+'</tbody></table>'+(items.length?'':'<p class="journal-empty">Записей нет</p>')+'</div>';
}

function renderJournal() {
  const scroll = $('.journal-sheet');
  const top = scroll?.scrollTop || 0;
  const left = scroll?.scrollLeft || 0;
  const links=journalActs();
  const items = journalSelection(rows.map(row=>journalRow(row,links)));
  exportRows = items;
  $('#main').classList.remove('analytics-page');
  $('#main').classList.add('journal-page');
  $('#main').innerHTML = '<header class="journal-toolbar"><h1>Реестр качества продукции</h1><div class="actions">'+
    '<input type="search" aria-label="Поиск по реестру" id="search" placeholder="Поиск по реестру" value="'+escape(filters.q || '')+'">'+
    '<span class="journal-found">Найдено <b>'+fmt(items.length)+'</b> из '+fmt(rows.length)+'</span>'+
    (journalFilters.size || filters.q ? '<button class="button secondary" data-journal-reset>Сбросить фильтры</button>' : '')+
    '</div><div class="actions"><button type="button" class="button secondary" data-journal-layout aria-pressed="'+
    journalAllFields+'">'+(journalAllFields?'Основные поля':'Все поля')+'</button>'+
    '<button class="button secondary" data-action="export">'+icon('download')+'Выгрузить Excel</button>'+
    (!data.shared?'<button class="button primary" data-journal-add>'+icon('plus')+'Добавить запись</button>':'')+
    '</div></header>'+journalSheet(items);

  $('.journal-sheet').scrollTo(left,top);
}

function journalFilterDialog(column) {
  const dialog = $('#dialog');
  const links=journalActs();
  const values = [...new Set(rows.map(row=>journalValue(journalRow(row,links).values,column)))].sort((a,b)=>a.localeCompare(b,'ru',{numeric:true}));
  const current = journalFilters.get(column);
  dialog.innerHTML = '<form><div class="dialog-heading"><h2>'+escape(data.headers[column])+'</h2>'+
    '<button type="button" class="icon-button" aria-label="Закрыть">'+icon('close')+'</button></div>'+
    '<div class="dialog-body journal-filter-body"><div class="actions">'+
    '<button type="button" class="button secondary" data-journal-sort="1">По возрастанию ↑</button>'+
    '<button type="button" class="button secondary" data-journal-sort="-1">По убыванию ↓</button></div>'+
    '<input type="search" aria-label="Поиск значений" placeholder="Поиск значений">'+
    '<label class="journal-check"><input type="checkbox" class="journal-select-all">Выбрать всё</label>'+
    '<div class="journal-filter-values">'+values.map((value,i)=>'<label class="journal-check"><input type="checkbox" value="'+i+'"'+
      (!current || current.has(value)?' checked':'')+'><span>'+escape(value || '(Пустые)')+'</span></label>').join('')+'</div></div>'+
    '<div class="dialog-foot"><button type="button" class="button secondary" data-journal-clear>Очистить фильтр</button>'+
    '<button class="button primary">Применить</button></div></form>';
  const all = dialog.querySelector('.journal-select-all');
  const options = [...dialog.querySelectorAll('.journal-filter-values input')];
  const visible = ()=>options.filter(option=>!option.closest('label').hidden);
  function updateAll() {
    const shown = visible();
    const selected = shown.filter(option=>option.checked).length;
    all.disabled = !shown.length;
    all.checked = shown.length>0 && selected===shown.length;
    all.indeterminate = selected>0 && selected<shown.length;
  }
  dialog.querySelector('[type=search]').oninput = ({target})=>{
    const query = normalize(target.value);
    options.forEach(option=>{ option.closest('label').hidden = !normalize(option.nextElementSibling.textContent).includes(query); });
    updateAll();
  };
  all.onchange = ()=>{ visible().forEach(option=>{ option.checked = all.checked; }); updateAll(); };
  dialog.querySelector('.journal-filter-values').onchange = updateAll;
  dialog.querySelector('.icon-button').onclick = ()=>dialog.close();
  function apply() {
    dialog.close();
    $('.journal-sheet').scrollTop = 0;
    renderJournal();
    $('[data-journal-filter="'+column+'"]')?.focus({preventScroll:true});
  }
  dialog.querySelectorAll('[data-journal-sort]').forEach(button=>{
    button.onclick = ()=>{ journalSort = [column,Number(button.dataset.journalSort)]; apply(); };
  });
  dialog.querySelector('[data-journal-clear]').onclick = ()=>{ journalFilters.delete(column); apply(); };
  dialog.querySelector('form').onsubmit = event=>{
    event.preventDefault();
    const selected = options.filter(option=>option.checked).map(option=>values[Number(option.value)]);
    if (selected.length===values.length) journalFilters.delete(column);
    else journalFilters.set(column,new Set(selected));
    apply();
  };
  updateAll();
  dialog.showModal();
}
