'use strict';

// Sheet «Журнал ОК», columns A–BB in the source workbook, at its saved 85% zoom.
const journalWidths = [
  7.855,14,30.141,33.855,23.711,19.285,15.141,14.570,14.711,11.570,12,23.855,23.141,15.855,15.285,12.855,
  16.711,18.285,15,15,12,...Array(11).fill(10.285),9.285,...Array(8).fill(10.426),10.855,11.426,
  20.426,15.570,64,17.711,21.285,48.711,22,42.426,16.855,16.855,22
];
const journalGroups = new Map([[21,{end:31,label:'Дополнительные коды причин НП'}],
  [32,{end:42,label:'Дополнительные коды дефектов НП'}]]);
const journalTitles = {7:'№ плавки/\nпартии',18:'Кол-во  изделий в партии, шт.',47:'Решение по \nАкту о НП'};
const journalLeft = new Set([2,3,4,11,45,48,49,50,51,52]);
const journalResultColors = new Map([
  [43, {'соответствует':'admit','несоответствует':'reject'}],
  [47, {'допустить':'admit','брак':'reject','доработать':'rework',
    'на согласовании':'pending','решение факультативно':'optional'}]
]);
const openJournalGroups = new Set();
const journalFilters = new Map();
let journalSort = null;

function journalLetter(col) {
  return (col>=26 ? String.fromCharCode(64+Math.floor(col/26)) : '') + String.fromCharCode(65+col%26);
}

function journalTitle(col) {
  return journalTitles[col] || data.headers[col];
}

function journalValue(values,col) {
  return col===1 ? (values[col] ? day(values[col]) : '') : String(values[col] ?? '');
}

function journalSelection() {
  const query = normalize(filters.q);
  const active = [...journalFilters];
  const items = rows.filter(row=>(!query || row.search.includes(query)) &&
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

function journalSheet(items) {
  const columns = journalWidths.flatMap((width,col)=>{
    const hidden = [...journalGroups].some(([start,group])=>col>start && col<=group.end && !openJournalGroups.has(start));
    return hidden ? [] : [{col,width:Math.round(width*7*.85)}];
  });
  const letters = columns.map(({col})=>{
    const group = journalGroups.get(col);
    const expanded = openJournalGroups.has(col);
    return '<th class="journal-letter"><span aria-hidden="true">'+journalLetter(col)+'</span>' +
      (group ? '<button data-journal-group="'+col+'" aria-label="'+group.label+'" aria-expanded="'+expanded+'">'+
        (expanded?'−':'+')+'</button>' : '')+'</th>';
  }).join('');
  const headers = columns.map(({col})=>{
    const sorted = journalSort?.[0]===col;
    const active = journalFilters.has(col);
    const type = col>=32 && col<=42 ? ' journal-defects' : col>=21 && col<=31 ? ' journal-causes' : '';
    return '<th scope="col" class="journal-column'+type+'"'+
      (sorted ? ' aria-sort="'+(journalSort[1]===1?'ascending':'descending')+'"' : '')+'>'+
      '<span>'+escape(journalTitle(col))+'</span><button data-journal-filter="'+col+'" aria-label="Фильтр: '+
      escape(journalTitle(col).replace(/\s+/g,' '))+'"'+(active?' class="enabled"':'')+'>' +
      (sorted?(journalSort[1]===1?'▴':'▾'):(active?icon('filter'):'▾'))+'</button></th>';
  }).join('');
  // Keep the worksheet row numbers stable when a filter or sort changes.
  const positions = new Map(rows.map(({id},index)=>[id,index+2]));
  const body = items.map(({id,values})=>'<tr data-journal-record="'+id+'"><th scope="row" class="journal-row-number">'+
    '<button data-edit="'+id+'" aria-label="Открыть запись № '+escape(values[0] || positions.get(id))+'">'+positions.get(id)+'</button></th>'+
    columns.map(({col})=>{
      const value = journalValue(values,col);
      const color = journalResultColors.get(col)?.[normalize(value)] || '';
      return '<td class="'+(journalLeft.has(col)?'journal-text ':'')+(color?'journal-'+color:'')+'">'+escape(value)+'</td>';
    }).join('')+'</tr>').join('');
  return '<div class="journal-sheet" tabindex="0" role="region" aria-label="Таблица листа Журнал ОК">'+
    '<table style="width:'+(42+columns.reduce((sum,{width})=>sum+width,0))+'px"><colgroup><col style="width:42px">'+
    columns.map(({width})=>'<col style="width:'+width+'px">').join('')+'</colgroup>'+
    '<thead><tr class="journal-letters" aria-label="Буквы столбцов"><th class="journal-corner"></th>'+letters+'</tr>'+
    '<tr><th scope="col" class="journal-row-number">1</th>'+headers+'</tr></thead>'+
    '<tbody>'+body+'</tbody></table>'+(items.length?'':'<p class="journal-empty">Записей нет</p>')+'</div>';
}

function renderJournal() {
  const scroll = $('.journal-sheet');
  const top = scroll?.scrollTop || 0;
  const left = scroll?.scrollLeft || 0;
  const items = journalSelection();
  exportRows = items;
  $('#main').classList.remove('analytics-page');
  $('#main').classList.add('journal-page');
  $('#main').innerHTML = '<header class="journal-toolbar"><h1>Журнал ОК</h1><div class="actions">'+
    '<input type="search" aria-label="Поиск по журналу" id="search" placeholder="Поиск по журналу" value="'+escape(filters.q || '')+'">'+
    (journalFilters.size || filters.q ? '<button class="button secondary" data-journal-reset>Сбросить фильтры</button>' : '')+
    '<button class="button secondary" data-action="export">'+icon('download')+'Выгрузить Excel</button></div></header>'+
    journalSheet(items)+'<div class="journal-status"><span>Журнал ОК</span><span>Записей: '+fmt(items.length)+' из '+fmt(rows.length)+'</span></div>';
  $('.journal-sheet').scrollTo(left,top);
}

function journalFilterDialog(column) {
  const dialog = $('#dialog');
  const values = [...new Set(rows.map(({values})=>journalValue(values,column)))].sort((a,b)=>a.localeCompare(b,'ru',{numeric:true}));
  const current = journalFilters.get(column);
  dialog.innerHTML = '<form><div class="dialog-heading"><h2>'+escape(journalTitle(column))+'</h2>'+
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
