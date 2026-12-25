'use strict';

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const fmt = value => new Intl.NumberFormat('ru-RU').format(value);
const day = value => value ? value.split('-').reverse().join('.') : '—';
const number = value => Number(String(value).replace(',', '.')) || 0;
const normalize = value => String(value ?? '').trim().toLocaleLowerCase('ru');
const icons = {
  logo: '<path d="M3 19V9l9-5 9 5v10"/><path d="M7 17v-4h3v4m4 0v-7h3v7M3 20h18"/>',
  home: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-6h6v6"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  journal: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v18m4-13h4m-4 4h4m-4 4h4"/>',
  defects: '<path d="m12 3 10 17H2zM12 9v4m0 3h.01"/>',
  causes: '<circle cx="11" cy="11" r="6"/><path d="m16 16 5 5m-10-13v3m0 3h.01"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  print: '<path d="M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  box: '<path d="m12 3 9 5v8l-9 5-9-5V8zM3 8l9 5 9-5m-9 5v8M7 5.8l9 5"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  scan: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M7 12h10"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/><circle cx="8" cy="7" r="1"/><circle cx="15" cy="12" r="1"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>'
};
const icon = name => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
const sections = {
  requests: ['Заявки на контроль','Заявки на операционный контроль',''],
  workflow: ['Задания ОТК', 'Задания на операционный контроль', ''],
  controlResults: ['Результаты контроля', 'Результаты операционного контроля', ''],
  controlActs: ['Акты несоответствия', 'Акты о несоответствии', ''],
  tracker: ['Задачи и поручения','Задачи и поручения',''],
  desk: ['Рабочий стол', 'Рабочий стол ОТК', 'Записи, требующие внимания'],
  overview: ['Проверенные ТМЦ', 'Количество проверенных ТМЦ по результатам операционного контроля', ''],
  journal: ['Реестр качества продукции', 'Реестр качества продукции', 'Записи контроля и детализация по ТМЦ'],
  defects: ['Дефекты НП', 'Анализ дефектов НП', 'Несоответствующая продукция по кодам дефектов'],
  causes: ['Причины НП', 'Анализ причин НП', 'Несоответствующая продукция по кодам причин'],
  acts: ['Акты НП', 'Решения по актам НП', 'Реестр актов и история согласования'],
  actions: ['Корректирующие действия', 'Корректирующие действия', 'Причины отклонений, мероприятия и сроки'],
  repeat: ['Повторяемость', 'Повторяемость несоответствий', 'Коды причин и дефектов, операции и назначения'],
  operations: ['Операции и участки', 'НП по операциям и участкам', 'Количество несоответствующей продукции в производственных разрезах'],
  tools: ['Справочники', 'Справочники и журнал изменений', 'Коды причин и дефектов, действия операторов и резервное копирование']
};
const analyticsTabs = ['overview','acts','defects','causes','actions','repeat','operations'];
const controlTabs = ['requests','workflow','controlResults','controlActs'];
const primaryTabs = [['desk','Рабочий стол сотрудника'],['overview','Аналитика'],
  ['requests','Операционный контроль'],['journal','Реестр качества продукции'],['tools','Справочники']];
const filterFields = [[2,'Наименование ТМЦ'],[17,'Участок'],[12,'Производственная операция'],
  [44,'№ акта НП'],[3,'Наименование по КД'],[4,'Обозначение ТМЦ'],[6,'Код КИС (НН)'],
  [48,'Проект применения'],[49,'Направление производства'],[11,'Назначение производства'],
  [10,'Производственная партия'],[9,'№ МТП'],[13,'№ произв. операции'],
  [14,'№ контрольной операции'],[47,'Решение по акту'],[43,'Заключение']];
const numeric = new Set([18,19,20,51,52]);
const pageSize = 20;
const reportColors = ['#a69bfb','#eeba61','#a4b8db','#7594aa'];
const results = ['Соответствующая продукция','Брак','На согласовании','Прочая НП'];
let data = {records: [], headers: []};
let rows = [];
let filters = {};
let section = 'overview';
let page = 1;
let expanded = false;
let selectedCode = '';
let wideColumns = false;
let exportRows = [];
let toastTimer;
let trendMode = 'results';
let reportMode = '';
let sort = [1, -1];

function notify(message, error = false) {
  const toast = $('#toast');
  toast.hidden = false;
  toast.classList.toggle('error', error);
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5400);
}

async function request(path, options) {
  if (options?.method === 'POST') {
    const operator = new TextEncoder().encode($('#operator').value.trim().slice(0,120));
    const header = [...operator].map(value=>value.toString(16).padStart(2,'0')).join('');
    options = {...options,headers:{...options.headers,'X-Journal-Operator':header}};
  }
  const response = await fetch('/api/' + path, options);
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    const error = new Error(details.error || 'Ошибка соединения с реестром');
    error.status = response.status;
    throw error;
  }
  return response;
}

function postJSON(path, body) {
  return request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}

async function refresh() {
  try {
    data = await (await request('data')).json();
  } catch (issue) {
    if (issue.status!==401) throw issue;
    data = {headers:[]};
    for (const id of ['nav','subnav','source-count']) document.getElementById(id).hidden=true;
    for (const id of ['operator','add','import','sign-out','session-name','app-version','review-user','demo-reset']) document.getElementById(id).hidden=true;
    $('#main').classList.remove('analytics-page','journal-page');
    DeskCenter.stop();
    await sessionLogin();
    return;
  }
  $('#operator').hidden = data.shared;
  if (!data.shared) $('#operator-staff').replaceChildren(...staffNames().map(name=>new Option(name,name)));
  $('#add').hidden = data.shared;
  $('#import').hidden = data.shared;
  $('#sign-out').hidden = !data.shared || Boolean(data.review_users);
  const picker=$('#review-user');
  picker.hidden=!data.review_users;
  $('#demo-reset').hidden=!data.persistent_demo;
  if (data.review_users) {
    picker.replaceChildren(...data.review_users.map(p=>new Option(p.label,p.id)));
    picker.value=String(data.user.id);
    picker.title=picker.selectedOptions[0]?.textContent || '';
  }
  $('#session-name').hidden = !data.shared || !picker.hidden;
  $('#session-name').textContent = data.user?.name || '';
  $('.app-name').href = isSupplyViewer() ? '#desk' : '#overview';
  if (isSupplyViewer()) section = masterSection();
  else if (data.shared && !location.hash) section = 'desk';
  if ((controlTabs.includes(section) || section==='desk' || section==='journal')) await refreshControl();
  const version = $('#app-version');
  const shownVersion = data.display_version || data.version;
  version.textContent = data.demo ? 'База с примерами' : data.review ?
    ['Проверка правок',shownVersion,data.review].filter(Boolean).join(' · ') : shownVersion ? 'Версия ' + shownVersion : '';
  version.classList.toggle('review-mode', Boolean(data.review || data.demo));
  version.hidden = !version.textContent;
  rows = data.records.map(([id, ...values]) => ({
    id, values,
    search: normalize(values.join(' ')),
    causes: codes(values.slice(21,32)),
    defects: codes(values.slice(32,43))
  }));
  indexRemarks(data.production_remarks || [],rows);
  $('#source-count').textContent = fmt(rows.length) + ' записей в базе';
  $('#source-count').hidden = isSupplyViewer();
  if (section==='tools') await refreshAudit();
  else render();
  if (section==='workflow') focusControlRoute();
}

function codes(values) {
  return [...new Set(values.flatMap(value => {
    const compact = String(value).trim().toUpperCase();
    const matches = compact.match(/[ДП]\s*\d+[А-ЯЁA-Z]*/gu);
    return matches ? matches.map(code => code.replace(/\s/g,'')) : compact ? [compact] : [];
  }))];
}

function isShopMaster() {
  return controlData.user?.shop_master === true;
}

function isSupplyViewer() {
  return data.user?.role === 'planner';
}

function masterSection() {
  const hash = location.hash;
  if (/^#(?:controlActs|controlResults)(?:\/[1-9]\d*)?$/.test(hash) || /^#requests\/[1-9]\d*$/.test(hash)) {
    return hash.slice(1).split('/')[0];
  }
  if (hash!=='#desk') history.replaceState(null,'','#desk');
  return 'desk';
}

function route() {
  const [next,id] = location.hash.slice(1).split('/');
  if (next !== 'journal') delete filters.q;
  section = isSupplyViewer() ? masterSection() : Object.hasOwn(sections, next) ? next : 'overview';
  selectedCode = '';
  reportMode = '';
  reportChoice = '';
  remarkStatus = '';
  if (section==='tools' && data.headers.length) refreshAudit();
  controlId = section==='workflow' && /^[1-9]\d*$/.test(id) ? Number(id) : null;
  if (section==='desk') { deskFilter = 'all'; resetHeadOverview(); }
  if ((controlTabs.includes(section) || section==='desk' || section==='journal') && data.headers.length) {
    const hash = location.hash;
    refreshControl().then(()=>{
      if (location.hash!==hash) return;
      render();
      if (section==='workflow') focusControlRoute();
    }).catch(error=>notify(error.message,true));
  }
  page = 1;
  sort = [1,-1];
  render();
  window.scrollTo(0,0);
}

function filtered() {
  const query = normalize(filters.q);
  return rows.filter(({values:v, search}) =>
    (!filters.from || v[1] >= filters.from) &&
    (!filters.to || v[1] <= filters.to) &&
    (!query || search.includes(query)) &&
    filterFields.every(([key]) => !filters[key] || String(v[key]) === filters[key]));
}

function batchTotals(items) {
  const batches = new Map();
  for (const {id, values:v} of items) {
    const identifiers = [v[9], v[10], v[7]].map(normalize);
    const key = JSON.stringify([normalize(v[2]), ...identifiers, identifiers.some(Boolean) ? '' : normalize(v[5]) || id]);
    batches.set(key, Math.max(number(v[18]), batches.get(key) || 0));
  }
  return [...batches.values()].reduce((a,b) => a+b, 0);
}

function quantities(items) {
  const totals = {batch: batchTotals(items), checked: 0, np: 0, accepted: 0, rejected: 0, pending: 0, other: 0, unknown: 0};
  for (const {values:v, causes} of items) {
    const np = number(v[20]);
    totals.checked += number(v[19]);
    totals.np += np;
    const decision = normalize(v[47]);
    if (decision.startsWith('допус')) totals.accepted += np;
    else if (decision === 'брак') totals.rejected += np;
    else if (decision === 'на согласовании') totals.pending += np;
    else totals.other += np;
    if (!causes.length) totals.unknown += np;
  }
  return totals;
}

function series(items) {
  return distribution(quantities(items));
}

function distribution(stats) {
  return [stats.checked - stats.rejected - stats.pending - stats.other, stats.rejected, stats.pending, stats.other];
}

function select(field, label) {
  const choices = [...new Set(rows.map(({values}) => String(values[field])).filter(Boolean))]
    .sort((a,b) => a.localeCompare(b,'ru',{numeric:true}));
  return '<label>' + label + '<select aria-label="' + label + '" data-filter="' + field + '"><option value="">Все</option>' +
    choices.map(value => '<option' + (filters[field] === value ? ' selected' : '') + '>' + escape(value) + '</option>').join('') +
    '</select></label>';
}

function filterPanel(sidebar = false) {
  const preferred = section==='repeat' ? [2,17,12,11,9,10,44] : [2,17,12,9,10,44];
  const visible = sidebar ? preferred.map(key=>filterFields.find(([field])=>field===key)) : filterFields.slice(0,3);
  const extra = filterFields.filter(field=>!visible.includes(field));
  const moreCount = extra.filter(([key]) => filters[key]).length;
  return '<form class="filter-panel' + (sidebar?' analytics-filters':'') + '" id="filters">' +
    (sidebar ? '<h2>' + icon('filter') + 'Фильтры</h2>' : '') + '<div class="filter-row">' +
    '<label class="period">Период контроля<span class="date-pair"><input type="date" aria-label="Начало периода" data-filter="from" value="' + (filters.from || '') + '"><span>—</span><input type="date" aria-label="Конец периода" data-filter="to" value="' + (filters.to || '') + '"></span></label>' +
    visible.map(([field,label]) => select(field,label)).join('') +
    '<button type="button" class="button secondary filter-more" data-action="filters" aria-expanded="' + expanded + '">' +
    icon('filter') + (sidebar?'Дополнительные фильтры':'Фильтры') + (moreCount ? ' · ' + moreCount : '') + '</button></div>' +
    (expanded ? '<div class="filter-extra">' + extra.map(([field,label])=>select(field,label)).join('') + '</div>' : '') +
    (sidebar || Object.values(filters).some(Boolean) ? '<button type="button" class="button primary reset" data-action="reset">Сбросить фильтры</button>' : '') +
    '</form>';
}

function metrics(stats) {
  const columns = [
    ['box','ТМЦ в партиях',stats.batch,'Объём партий','blue'],
    ['scan','Кол-во ВИК',stats.checked,'Проверено по всем операциям','violet'],
    ['check','Допущено НП',stats.accepted,'По решению акта','green'],
    ['defects','Брак',stats.rejected,'По решению акта','red'],
    ['clock','На согласовании',stats.pending,'НП без окончательного решения','amber']
  ];
  return '<div class="metrics">' + columns.map(([glyph,label,value,note,color]) =>
    '<article class="card metric"><div class="metric-head"><span class="metric-icon ' + color + '">' + icon(glyph) + '</span><span>' + label + '</span></div><strong>' +
    fmt(value) + ' <small>шт.</small></strong><p>' + note + '</p></article>').join('') + '</div>';
}

function legend(names, colors) {
  return '<div class="legend">' + names.map((name,i) => '<span><i style="background:' + colors[i] + '"></i>' + name + '</span>').join('') + '</div>';
}

function donut(stats) {
  const values = distribution(stats);
  return reportCard('Итоги контроля','Распределение проверенных изделий',
    categoricalChart(results.map((name,i)=>[name,values[i]]),reportColors,'проверено, шт.'));
}

function timeline(items) {
  const monthly = new Map();
  for (const row of items) {
    const label = row.values[1].slice(0,7);
    if (!monthly.has(label)) monthly.set(label, []);
    monthly.get(label).push(row);
  }
  const split = trendMode === 'results';
  const names = split ? results : ['Все изделия с НП'];
  const colors = split ? reportColors : [reportColors[1]];
  const keys = [...monthly.keys()].sort();
  const start = (filters.from || keys[0] || '').slice(0,7);
  const end = (filters.to || keys.at(-1) || '').slice(0,7);
  if (keys.length && start <= end) {
    const cursor = new Date(start + '-01T00:00:00Z');
    for (let i=0; i<1200; i++) {
      const key = cursor.toISOString().slice(0,7);
      if (key > end) break;
      if (!monthly.has(key)) monthly.set(key, []);
      cursor.setUTCMonth(cursor.getUTCMonth()+1);
    }
  }
  const bars = [...monthly].sort(([a],[b]) => a.localeCompare(b)).map(([key, group]) =>
    [key, split ? series(group) : [group.reduce((sum,row) => sum + number(row.values[20]), 0)]]);
  const peak = Math.max(1,...bars.map(([,values]) => values.reduce((a,b)=>a+b,0)));
  const scale = 10 ** Math.floor(Math.log10(peak));
  const top = Math.ceil(peak / (scale / 2)) * (scale / 2);
  return '<article class="card chart-card trend-card"><div class="card-heading"><div><h2>Динамика контроля</h2><p>Количество изделий по месяцам, шт.</p></div>' +
    '<select aria-label="Показатель динамики" id="trend-mode"><option value="results"' + (split ? ' selected':'') + '>Итоги контроля</option><option value="np"' + (!split ? ' selected':'') + '>Все изделия с НП</option></select></div>' +
    legend(names,colors) + (bars.length ? '<div class="chart-area"><div class="axis">' +
      [1,.75,.5,.25,0].map(t => '<span>' + fmt(Math.round(top*t)) + '</span>').join('') +
      '</div><div class="plot-scroll" role="region" aria-label="График по месяцам" tabindex="0">' +
      '<div class="plot" style="--months:' + bars.length + '">' + bars.map(([key,values],i) => {
        const [year, month] = key.split('-');
        const label = new Intl.DateTimeFormat('ru',{month:'short',timeZone:'UTC'}).format(new Date(key + '-01T00:00:00Z')).replace('.','');
        const title = month + '.' + year + ' · ' + names.map((name,j) => name + ': ' + fmt(values[j])).join(' · ');
        return '<div class="bar-slot"><div class="bar" tabindex="0" aria-label="' + escape(title) + '" title="' + escape(title) + '">' +
          values.map((value,j) => '<i style="height:' + Math.max(0, value/top*100) + '%;background:' + colors[j] + '"></i>').join('') +
          '</div><small>' + (i % Math.max(1,Math.ceil(bars.length/8)) === 0 ? label + ' ’' + year.slice(2) : '') + '</small></div>';
      }).join('') + '</div></div></div>' : empty()) + '</article>';
}

function byProduct(items) {
  const products = new Map();
  for (const item of items) {
    const name = item.values[2] || 'Без наименования';
    if (!products.has(name)) products.set(name, []);
    products.get(name).push(item);
  }
  return [...products].map(([name,group]) => [name,series(group)]).sort((a,b) => b[1].reduce((x,y)=>x+y,0)-a[1].reduce((x,y)=>x+y,0)).slice(0,12);
}

function rankings(items) {
  const products = byProduct(items);
  const maximum = products[0]?.[1].reduce((a,b)=>a+b,0) || 1;
  const percent = new Intl.NumberFormat('ru-RU',{style:'percent',maximumFractionDigits:1});
  return [[false,'Количество проверенных изделий по ТМЦ'],[true,'Соотношение результатов по ТМЦ']].map(([relative,title])=>{
    const bars = products.map(([name,raw])=>{
      const values = raw.map(v=>Math.max(0,v));
      const total = values.reduce((a,b)=>a+b,0);
      const denominator = (relative ? total : maximum) || 1;
      const segments = values.map((value,i)=>{
        if (!value) return '';
        const width = Math.min(100,value/denominator*100);
        const label = relative ? percent.format(value/denominator) : fmt(value);
        return '<i style="width:' + width + '%;background:' + reportColors[i] + '" title="' + results[i] +
          ' · ' + label + '">' + (width >= 12 ? label : '') + '</i>';
      }).join('');
      const unavailable = name==='Без наименования';
      return '<button class="rank-row" data-product="' + escape(name) + '" aria-pressed="' +
        (filters[2]===name) + '"' + (unavailable?' disabled':'') + '><span title="' + escape(name) + '">' + escape(name) +
        '</span><span class="rank-track">' + segments + '</span>' +
        (relative?'':'<b>' + fmt(total) + '</b>') + '</button>';
    }).join('');
    return reportCard(title,'Двенадцать наименований с наибольшим объёмом проверок',
      legend(results,reportColors) + (bars?'<div class="ranking' + (relative?' relative':'') + '">' + bars + '</div>':empty()));
  }).join('');
}

function navigation(analytics) {
  const links = (entries,active,label)=>entries.map(([key,name])=>
    '<a href="#'+key+'" class="'+(active===key?'active':'')+'"'+(active===key?' aria-current="'+label+'"':'')+'>'+name+'</a>').join('');
  const master = isSupplyViewer();
  const tabs = master ? [] : analytics ? analyticsTabs : controlTabs.includes(section) ? controlTabs : [];
  $('#nav').innerHTML = master ? links([['desk','Рабочий стол главного специалиста УМТСиК'],['controlResults','Результаты контроля'],
    ['controlActs','Акты несоответствий']],section==='requests'?'desk':section,'page') :
    links(Tracker.enabled() ? [primaryTabs[0],['tracker','Задачи и поручения'],...primaryTabs.slice(1)] : primaryTabs,analytics?'overview':tabs.length?'requests':section,tabs.length?'location':'page');
  $('#nav').hidden = false;
  $('#subnav').hidden = !tabs.length;
  if (tabs.length) $('#subnav').innerHTML = links(tabs.map(key=>[key,sections[key][0]]),section,'page');
}

function empty(message = 'По выбранным фильтрам данных нет') {
  return '<div class="empty">' + icon('journal') + '<span>' + message + '</span></div>';
}

function codeReport(items, stats) {
  const field = section;
  const dictionary = data[field === 'defects' ? 'Код дефекта НП' : 'Код причины НП'] || {};
  const quant = new Map();
  for (const row of items) {
    if (number(row.values[20]) <= 0) continue;
    for (const code of row[field]) quant.set(code, (quant.get(code) || 0) + number(row.values[20]));
  }
  const entries = [...quant].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0],'ru',{numeric:true}));
  const noun = field === 'defects' ? 'дефектам' : 'причинам';
  return '<article class="card chart-card report-card"><div class="card-heading"><div><h2>Количество НП по ' + noun +
    '</h2><p>Выберите код, чтобы открыть соответствующие записи</p></div>' + (field === 'causes' ?
    '<div class="unknown">НП без кода причины <strong>' + fmt(stats.unknown) + ' шт.</strong></div>' : '') +
    '</div>' + (entries.length ? '<div class="code-list"><table><thead><tr><th>Код</th><th>Описание</th><th>Количество НП, шт.</th></tr></thead><tbody>' +
    entries.map(([code,total]) => '<tr class="' + (selectedCode === code ? 'selected' : '') + '"><td><button class="code-tag" data-code="' + escape(code) +
    '" aria-pressed="' + (selectedCode === code) + '">' + escape(code) + '</button></td><td>' + escape(dictionary[code] || 'Описание отсутствует в справочнике') +
    '</td><td><div class="code-bar"><i style="width:' + 100*total/entries[0][1] + '%"></i><b>' + fmt(total) + '</b></div></td></tr>').join('') +
    '</tbody></table></div><p class="method-note">Если в записи указано несколько кодов, количество НП отражается по каждому коду. Итоги детализации считаются по записям.</p>' : empty()) + '</article>';
}

function outcome(value) {
  const color = ({'соответствует':'green','несоответствует':'red','допустить':'green','брак':'red','на согласовании':'amber'})[normalize(value)] || 'neutral';
  return '<span class="badge ' + color + '">' + escape(value) + '</span>';
}

function recordTable(items, analysis) {
  exportRows = items;
  const defaultColumns = analysis ? [1,2,4,17,12,44,47,19,20] : [1,2,4,17,18,19,20,43];
  const columns = wideColumns ? data.headers.map((_,i)=>i).filter(i=>i<54) : defaultColumns;
  const labels = {1:'Дата контроля',2:'Наименование ТМЦ',4:'Обозначение',12:'Произв. операция',17:'Участок',18:'В партии',19:'Проверено',20:'НП',43:'Заключение',44:'№ акта НП',47:'Решение по акту'};
  const compare = (a,b) => numeric.has(sort[0]) ? number(a)-number(b) : String(a).localeCompare(String(b),'ru',{numeric:true});
  const sorted = [...items].sort((a,b)=> sort[1]*compare(a.values[sort[0]],b.values[sort[0]]) || b.id-a.id);
  const pages = Math.max(1,Math.ceil(items.length/pageSize));
  page = Math.min(page,pages);
  const start = (page-1)*pageSize;
  const stats = quantities(items);
  return '<article class="card chart-card records-card"><div class="card-heading table-heading"><div><h2>' +
    (analysis ? 'Детализация несоответствий' : section==='overview' ? 'Детализация по проверенным ТМЦ' : 'Записи реестра') + (selectedCode ? ' <span class="badge blue">' + escape(selectedCode) + '</span>' : '') +
    '</h2><p>' + fmt(items.length) + ' записей по текущим фильтрам</p></div><div class="actions">' +
    (selectedCode ? '<button class="button secondary" data-action="clear-code">Снять выбор кода</button>' : '') +
    '<button class="button secondary" data-action="columns">' + (wideColumns ? 'Краткий вид' : 'Все поля') + '</button>' +
    '<button class="button secondary" data-action="export">' + icon('download') + 'Выгрузить Excel</button></div></div>' +
    (items.length ? '<div class="table-scroll"><table><thead><tr>' + columns.map(i => '<th><button data-sort="' + i + '">' +
    escape(labels[i] || data.headers[i]) + (sort[0]===i ? (sort[1]>0 ? ' ↑' : ' ↓') : '') + '</button></th>').join('') +
    '<th><span class="sr-only">Действия</span></th></tr></thead><tbody>' + sorted.slice(start,start+pageSize).map(({id,values}) =>
      '<tr>' + columns.map(i => {
        const v = values[i];
        const shown = i===1 ? day(v) : !v && v!==0 ? '—' : [43,47].includes(i) ? outcome(v) : numeric.has(i) ? fmt(number(v)) : escape(v);
        return '<td' + (numeric.has(i) ? ' class="numeric"' : '') + ' title="' + escape(v) + '">' + shown + '</td>';
      }).join('') + '<td><button class="text-button" data-edit="' + id + '">Открыть</button></td></tr>').join('') +
    '</tbody></table></div>' : empty()) +
    '<div class="table-foot"><span>В партиях <b>' + fmt(stats.batch) + '</b> · Проверено <b>' + fmt(stats.checked) + '</b> · НП <b>' + fmt(stats.np) + '</b></span>' +
    '<div class="pagination"><button class="button secondary" data-action="prev" ' + (page===1?'disabled':'') + ' aria-label="Предыдущая страница">‹</button><span>' +
    page + ' / ' + pages + '</span><button class="button secondary" data-action="next" ' + (page===pages?'disabled':'') + ' aria-label="Следующая страница">›</button></div></div></article>';
}

function render() {
  if (!data.headers.length) return;
  queueMicrotask(DeskCenter.mount);
  $('#add').hidden = data.shared || section==='journal';
  if (section==='journal') {
    navigation(false);
    renderJournal();
    return;
  }
  $('#main').classList.remove('journal-page');
  $('#main').classList.toggle('control-page', controlTabs.includes(section));
  if (section==='tracker') {
    navigation(false);
    Tracker.mount(false);
    return;
  }
  let [,title,description] = sections[section];
  const analytics = analyticsTabs.includes(section);
  const personalDesk = section==='desk' && data.shared;
  const department = personalDesk && departmentDeskActive();
  const supervisoryView = personalDesk && location.hash==='#desk/controllers' && canControl('head');
  const inspector = personalDesk && (controlData.user?.role==='inspector' || supervisoryView);
  const engineer = personalDesk && controlData.user?.role==='engineer';
  if (personalDesk) {
    title = isShopMaster() ? 'Рабочий стол мастера участка' : isSupplyViewer() ? 'Рабочий стол главного специалиста УМТСиК' : department ? 'Рабочий стол начальника ОТК' : supervisoryView ? 'Контролёры ОТК и печать ярлыков' : inspector ? 'Рабочий стол контролёра' : engineer ? 'Рабочий стол инженера ОТК' : 'Рабочий стол сотрудника';
    const position = controlData.user?.position;
    if (position && !supervisoryView) {
      const job = {
        'Заместитель начальника ОТК':'заместителя начальника ОТК',
        'Начальник ОТК':'начальника ОТК',
        'Ведущий инженер ОТК':'ведущего инженера ОТК',
        'Главный специалист ОТК':'главного специалиста ОТК',
        'Контролер качества продукции и технологического процесса':'контролёра качества продукции и технологического процесса'
      }[position];
      title = job ? 'Рабочий стол ' + job : 'Рабочий стол · ' + escape(position);
    }
    description = '';
  }
  const workflowPage = controlTabs.includes(section) || personalDesk;
  const items = filtered();
  const stats = quantities(items);
  const codePage = section==='defects' || section==='causes';
  const details = codePage ? items.filter(row=>number(row.values[20])>0 &&
    (!selectedCode || row[section].includes(selectedCode))) : [];
  const dates = rows.map(row=>row.values[1]).sort();
  navigation(analytics);
  const report = {desk:personalDesk ? (controlData.user ? (isSupplyViewer() ? masterDesk : department ? departmentDesk : inspector ? inspectorDesk : engineer ? engineerDesk : employeeDesk) :
    ()=>'<div class="loading">Загрузка рабочего стола…</div>') : deskReport, workflow:controlReport, requests:requestReport,
    controlResults:controlResultsReport, controlActs:controlActsReport,
    acts:actReport, actions:actionsReport, repeat:repeatReport, operations:operationReport, tools:toolsReport}[section];
  const pageTitle = '<div class="page-heading' + (analytics?' analytics-heading':'') + '"><div><h1>' + title + '</h1>' +
    (description?'<p>'+description+'</p>':'') + '</div>' +
    (inspector && !supervisoryView ? '<span class="inspector-heading-meta">'+escape(controlData.user.name)+' · '+day(controlData.today)+'</span>' : '')+
    (workflowPage || analytics ? '' : '<div class="period-label">' + icon('calendar') + '<span>' +
       day(filters.from || dates[0]) + ' — ' + day(filters.to || dates.at(-1)) + '</span></div>') + '</div>';
  const content = report ? report(items) : section==='overview' ?
    '<div class="chart-grid analytics-rankings">' + rankings(items) + '</div>' +
      recordTable(items,false) + '<div class="chart-grid">' + timeline(items) + donut(stats) + '</div>' + remarksOverview(items) :
    codePage ? codeReport(items,stats) + recordTable(details,true) + relatedRemarks(details,section==='defects'?selectedCode:'') :
      recordTable(items,false);
  const summary = workflowPage || ['tools','acts','actions'].includes(section) ? '' : metrics(stats);
  const info = (workflowPage || section==='tools' ? '' : '<details class="calculation"><summary>' + icon('info') + 'Как рассчитываются показатели</summary>' +
    '<p>Объём партии — максимальное значение в группе с одинаковыми наименованием ТМЦ, номером МТП, производственной партией и номером плавки или партии. Без этих идентификаторов используется серия изделия, а при её отсутствии — отдельная запись.</p>' +
    '<p>ВИК — сумма проверенных количеств по операциям. Допущено, брак и согласование — количество НП по соответствующим решениям. В итогах контроля допущенные входят в соответствующую продукцию; брак, согласование и прочая НП выделены отдельно.</p></details>');
  $('#main').classList.toggle('analytics-page',analytics);
  const trackerDesk = personalDesk && Tracker.enabled() && (department || ['#desk','#desk/tasks',''].includes(location.hash));
  if (trackerDesk && location.hash==='#desk/tasks') {
    Tracker.mount(true);
    return;
  }
  const deskExtras = department ? '' : (trackerDesk ? '<div id="tracker-desk"></div>' : '') +
    (['desk','controlActs'].includes(section) && controlData.user ? actNotices() : '');
  $('#main').innerHTML = pageTitle + deskExtras + (analytics ? '<div class="analytics-layout">' + filterPanel(true) +
    '<div class="analytics-content">' + summary + content + info + '</div></div>' :
    (workflowPage || section==='tools' ? '' : filterPanel()) + summary + content + info);
  if (trackerDesk) Tracker.mount(true);

}

function entrySection(title,tone,controls) {
  return '<section class="entry-section entry-'+tone+'"><h3>'+title+'</h3>'+
    '<div class="form-grid">'+controls+'</div></section>';
}

function editRecord(id) {
  const row = rows.find(item=>item.id===id);
  const linked=row && data.shared?journalRow(row,journalActs()):null;
  const values = linked?.values || row?.values || Array(62).fill('');
  const act=linked?.act;
  const actLinkBlock=act?'<div class="entry-wide actions">'+controlLink('controlActs/'+act.id,'Открыть акт несоответствия')+
    journalStatus(act)+'<span>'+escape(act.kind)+'</span></div>':'';
  const dialog = $('#dialog');
  const sections = [
    ['Идентификация ТМЦ','identity',[0,1,2,3,4,5,6,9,10,11,48,49]],
    ['Материал и партия','material',[7,8,53]],
    ['Операция и документы контроля','control',[12,13,14,15,16,17,46,51,52]],
    ['Количество и заключение','quantity',[18,19,20,43]],
    ['Акт, решение и коды НП','act',[44,47,45]],
    ['Корректирующие действия','corrective',[54,55,56,57,58,59,60,61]],
    ['Примечание','notes',[50]]
  ];
  const long = new Set([45,50,54,55,56,59]);
  const field = i => {
    const label = escape(data.headers[i]);
    const value = escape(values[i]);
    const type = i===1 || i===58 ? 'date' : numeric.has(i) ? 'number' : 'text';
    const choices = i===43 ? ['Соответствует',values[i]==='Не соответствует'?'Не соответствует':'Несоответствует'] : i===47 ? ['Допустить','Доработать','Брак','На согласовании','Решение факультативно'] : [];
    if (choices.length) {
      const options = [...new Set([...choices,...(values[i] ? [values[i]] : [])])];
      return '<label>' + label + '<select name="f' + i + '"><option value="">—</option>' +
        options.map(v=>
          '<option value="'+escape(v)+'"' + (v===values[i]?' selected':'') + '>' + escape(i===43?journalConclusion(v):v) + '</option>').join('') + '</select></label>';
    }
    const staff = i===46 ? staffNames('otk') : i===57 ? staffNames() : [];
    const historical = filterFields.some(([key])=>key===i) ? rows.map(({values:v})=>String(v[i])).filter(Boolean) : [];
    const suggestions = [...new Set([...staff,...historical])];
    return '<label'+(long.has(i)?' class="entry-wide"':'')+'>' + label + (long.has(i) ? '<textarea name="f' + i + '">' + value + '</textarea>' :
      '<input name="f' + i + '" type="' + type + '" value="' + value + '"' + (i===1 || i===2 ? ' required' : '') +
      (numeric.has(i) ? ' min="0" step="' + (i>=51 ? 'any' : '1') + '"' : '') + (suggestions.length ? ' list="options-' + i + '"' : '') + '>' +
      (suggestions.length ? '<datalist id="options-' + i + '">' + suggestions.map(v=>'<option value="' + escape(v) + '">').join('') + '</datalist>' : '')) + '</label>';
  };
  const codeFields = (key,first) => {
    const suggestions = Object.entries(data[key] || {});
    return '<label>' + key + ' <span class="muted">(через запятую, до 11)</span><input name="' + first + '" value="' +
      escape(values.slice(first,first+11).filter(Boolean).join(', ')) + '" list="code-' + first + '"></label><datalist id="code-' +
      first + '">' + suggestions.map(([code,desc])=>'<option value="' + escape(code) + '">' + escape(desc) + '</option>').join('') + '</datalist>';
  };
  const blocks = sections.map(([title,tone,fields])=>entrySection(title,tone,(tone==='act'?actLinkBlock:'')+fields.map(field).join('')+
    (tone==='act'?codeFields('Код причины НП',21)+codeFields('Код дефекта НП',32):''))).join('');
  dialog.innerHTML = '<form id="record-form" class="entry-form"><div class="dialog-heading"><div><h2>' +
    (row ? 'Запись контроля' : 'Новая запись') + '</h2><p>' + (row ?
      escape([values[2], values[1] && day(values[1])].filter(Boolean).join(' · ')) +
      (data.shared?' · Просмотр':'') : 'Укажите дату контроля и наименование ТМЦ') +
    '</p></div><button type="button" class="icon-button" aria-label="Закрыть">' +
    icon('close') + '</button></div><div class="dialog-body">'+blocks+'<div class="form-error" role="alert"></div></div>' +
    '<div class="dialog-foot"><button type="button" class="button secondary cancel">'+
    (data.shared?'Закрыть запись':'Отмена')+'</button>'+
    (data.shared?'':'<button type="submit" class="button primary">Сохранить</button>')+'</div></form>';
  dialog.querySelector('.icon-button').onclick = dialog.querySelector('.cancel').onclick = () => dialog.close();
  if (act) dialog.querySelector('a[href^="#controlActs/"]').onclick=()=>dialog.close();
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (data.shared) return;
    const form = event.target;
    const error = form.querySelector('.form-error');
    const save = form.querySelector('button[type="submit"], .dialog-foot .primary');
    const fields = new FormData(form);
    const updated = [...values];
    for (const i of sections.flatMap(([, ,fields])=>fields)) {
      const value = String(fields.get('f'+i)).trim();
      updated[i] = numeric.has(i) && value ? Number(value) : value;
    }
    for (const first of [21,32]) {
      const before = values.slice(first,first+11);
      const value = String(fields.get(first)).trim();
      if (value === before.filter(Boolean).join(', ')) continue;
      const list = value.split(/[,;\s]+/).filter(Boolean);
      if (list.length>11) { error.textContent = 'Допускается до 11 кодов каждого типа'; return; }
      for (let j=0;j<11;j++) updated[first+j] = list[j] || '';
    }
    if (!row && !updated[0]) updated[0] = Math.max(0,...rows.map(item=>number(item.values[0]))) + 1;
    save.disabled = true;
    try {
      await postJSON('records' + (row ? '/' + row.id : ''),updated);
      dialog.close();
      await refresh();
      notify('Запись сохранена');
    } catch (issue) { error.textContent = issue.message; }
    finally { save.disabled = false; }
  };
  if (data.shared) {
    dialog.querySelectorAll('input,textarea').forEach(field=>{field.readOnly=true;});
    dialog.querySelectorAll('select').forEach(field=>{field.disabled=true;});
  }
  dialog.showModal();
}

async function downloadFile(response,filename) {
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

async function exportSelection() {
  try {
    const response = await request('export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:exportRows.map(row=>row.id)})});
    await downloadFile(response,'Реестр качества продукции.xlsx');
  } catch (issue) { notify(issue.message,true); }
}

let preparingPrint = false;

function clearPrintDocument() {
  $('#print-surface').replaceChildren();
  $('#print-page-size').textContent = '';
}

window.addEventListener('afterprint',clearPrintDocument);

async function openPrintDialog(loadDocument) {
  if (preparingPrint) return;
  preparingPrint = true;
  notify('Готовлю документ к печати…');
  clearPrintDocument();
  try {
    const {pages} = await (await loadDocument()).json();
    if (!pages.length) throw new Error('В документе нет страниц для печати');
    const {width,height} = pages[0];
    $('#print-page-size').textContent = '@page { size: '+width+'mm '+height+'mm; margin: 0; }';
    const sheets = pages.map(page => {
      const sheet = document.createElement('img');
      sheet.src = 'data:image/png;base64,'+page.image;
      sheet.style.width = page.width+'mm';
      sheet.style.height = page.height+'mm';
      return sheet;
    });
    $('#print-surface').append(...sheets);
    await Promise.all(sheets.map(sheet=>sheet.decode()));
    $('#toast').hidden = true;
    window.print();
  } catch (issue) {
    clearPrintDocument();
    throw issue;
  } finally {
    preparingPrint = false;
  }
}

function printControlLabels(tasks) {
  return openPrintDialog(()=>postJSON('workflow/labels.print',{tasks}));
}

async function printDocument(button) {
  const {print:kind,task} = button.dataset;
  button.disabled = true;
  try {
    if (kind==='label') {
      await printControlLabels([Number(task)]);
    } else {
      await openPrintDialog(()=>request('workflow/' + task + '/' + kind + '.print'));
    }
  } catch (issue) { notify(issue.message,true); }
  finally { button.disabled = false; }
}

$('#main').addEventListener('change', event => {
  const target = event.target;
  if (target.id==='staff-directory-group') { staffGroup = target.value; render(); $('#staff-directory-group').focus(); return; }
  const key = target.dataset.filter;
  if (key) {
    const filterScroll = $('#filters')?.scrollTop || 0;
    filters[key] = target.value;
    page = 1;
    selectedCode = '';
    reportChoice = '';
    remarkStatus = '';
    render();
    $('#filters').scrollTop = filterScroll;
    const updated = [...$('#filters').querySelectorAll('[data-filter]')].find(input=>input.dataset.filter===key);
    updated?.focus({preventScroll:true});
  }
  if (target.id==='remark-status') { remarkStatus = target.value; render(); }
  if (target.id==='department-period') { departmentPeriod = target.value; render(); $('#department-period').focus(); }
  if (target.id==='inspector-owner') { inspectorDeskOwner = target.value; inspectorSelectedLabels.clear(); render(); $('#inspector-owner').focus(); }
  if (target.id==='trend-mode') { trendMode = target.value; render(); }
});
$('#main').addEventListener('submit', event => event.preventDefault());
$('#main').addEventListener('input', event => {
  const {id,value,selectionStart,selectionEnd} = event.target;
  if (id==='code-search') codeSearch = value;
  else if (id==='search') {
    filters.q = value;
    $('.journal-sheet').scrollTop = 0;
  }
  else return;
  page = 1;
  render();
  const search = document.getElementById(id);
  search.focus();
  if (selectionStart !== null) search.setSelectionRange(selectionStart,selectionEnd);
});
$('#main').addEventListener('click', event => {
  const control = event.target.closest('button');
  if (!control) {
    if (event.target.closest('a')) return;
    const row = event.target.closest('[data-journal-record]');
    if (row && !window.getSelection()?.toString()) editRecord(Number(row.dataset.journalRecord));
    return;
  }
  if (handleControlRegistryClick(control) || handleHeadDeskClick(control) || handleInspectorDeskClick(control)) return;
  const {action,edit,code,product,stage,dict,reportMode:mode,reportChoice:choice,sort:column} = control.dataset;
  const {journalFilter,journalReset} = control.dataset;
  if (control.hasAttribute('data-journal-layout')) {
    journalAllFields = !journalAllFields;
    $('.journal-sheet').scrollLeft = 0;
    renderJournal();
    $('[data-journal-layout]').focus({preventScroll:true});
    return;
  }
  if (control.hasAttribute('data-journal-add')) { editRecord(); return; }
  if (journalFilter !== undefined) { journalFilterDialog(Number(journalFilter)); return; }
  if (journalReset !== undefined) {
    journalFilters.clear();
    delete filters.q;
    $('.journal-sheet').scrollTop = 0;
    renderJournal();
    $('#search').focus();
    return;
  }
  if (control.dataset.reworkFilter) {
    reworkFilter=control.dataset.reworkFilter;
    render();
    $('[data-rework-filter="'+reworkFilter+'"]').focus({preventScroll:true});
    return;
  }
  if (control.dataset.deskFilter) {
    deskFilter = control.dataset.deskFilter;
    render();
    $('[data-desk-filter="'+deskFilter+'"]').focus();
    return;
  }
  if (control.hasAttribute('data-work-refresh')) {
    control.disabled = true;
    refresh().catch(error=>notify(error.message,true))
      .finally(()=>{control.disabled=false;});
    return;
  }
  if (control.dataset.print) { printDocument(control); return; }
  if (control.dataset.requestAction) {
    control.disabled = true;
    handleRequest(control.dataset.requestAction,Number(control.dataset.requestId))
      .catch(error=>notify(error.message,true)).finally(()=>{control.disabled=false;});
    return;
  }
  if (control.dataset.control) { handleControl(control.dataset.control,control.dataset.id); return; }
  if (stage !== undefined) { editStage(stage); return; }
  if (dict !== undefined) { editDictionary(dict); return; }
  if (mode !== undefined) {
    if (section==='tools') { codeGroup = ['staff','participants','designers','deputies'].includes(mode) ? mode : Number(mode); codeSearch = ''; }
    else reportMode = mode;
    reportChoice = '';
    remarkStatus = '';
    page = 1;
    render();
    return;
  }
  if (choice !== undefined) {
    reportChoice = reportChoice === choice ? '' : choice;
    page = 1;
    render();
    if (reportChoice) $('.report-selection')?.scrollIntoView({block:'start'});
    return;
  }
  if (edit) { editRecord(Number(edit)); return; }
  if (action==='export') { exportSelection(); return; }
  if (action==='filters') expanded = !expanded;
  if (action==='reset') { filters={}; selectedCode=''; reportChoice=''; remarkStatus=''; page=1; }
  if (action==='columns') wideColumns = !wideColumns;
  if (action==='clear-code') { selectedCode=''; page=1; }
  if (action==='next') page++;
  if (action==='prev') page--;
  if (column!==undefined) { sort = [Number(column), sort[0]===Number(column) ? -sort[1] : 1]; page=1; }
  if (code) { selectedCode = selectedCode===code ? '' : code; page=1; }
  if (product) {
    filters[2]=filters[2]===product ? '' : product;
    page=1;
    render();
    return;
  }
  if (action || column!==undefined || code) render();
  if (code && selectedCode) $('.records-card').scrollIntoView({block:'start',behavior:'smooth'});
});

let savingScreen = Promise.resolve();
function rememberScreen() {
  if (!data.persistent_demo) return;
  const headers={'X-Demo-Route':location.hash || '#desk','X-Demo-User':String(data.user.id)};
  savingScreen = savingScreen.then(()=>request('demo-route',{method:'POST',headers,keepalive:true}))
    .catch(()=>notify('Не удалось запомнить открытый раздел',true));
}
window.addEventListener('hashchange',rememberScreen);

$('#demo-reset').onclick = async event=>{
  if (!confirm('Сбросить базу с примерами? Все изменения в учебной базе будут удалены. Рабочая база останется без изменений.')) return;
  const button=event.currentTarget;
  button.disabled=true;
  button.textContent='Восстанавливаем примеры…';
  const progress=document.createElement('dialog');
  progress.textContent='Восстанавливаем базу с примерами. Дождитесь открытия рабочего стола.';
  progress.oncancel=event=>event.preventDefault();
  document.body.append(progress);
  progress.showModal();
  try {
    await savingScreen;
    await request('demo-reset',{method:'POST',headers:{'X-Reset-Demo':'confirm'}});
    history.replaceState(null,'','#desk');
    location.reload();
  } catch (issue) {
    button.disabled=false;
    button.textContent='Сбросить базу с примерами';
    progress.close();
    progress.remove();
    notify(issue.message,true);
  }
};

$('#review-user').onchange = async event=>{
  const picker=event.target;
  picker.disabled=true;
  try {
    await postJSON('review-user/'+picker.value,{});
    location.replace(location.pathname+'#desk');
    location.reload();
  } catch (issue) {
    picker.value=String(data.user.id);
    picker.title=picker.selectedOptions[0]?.textContent || '';
    picker.disabled=false;
    notify(issue.message,true);
  }
};
$('#sign-out').onclick = async () => {
  try {
    await postJSON('logout',{});
    location.reload();
  } catch (issue) { notify(issue.message,true); }
};
$('#add').onclick = () => { if (data.headers.length) editRecord(); };
$('#import').onclick = () => $('#file').click();
$('#file').onchange = async () => {
  const file = $('#file').files[0];
  if (!file) return;
  $('#import').disabled = true;
  notify('Загрузка книги Excel…');
  try {
    const reply = await (await request('import',{method:'POST',body:file})).json();
    await refresh();
    if (reply.remarks !== undefined) {
      notify((reply.changed ? 'Загружено замечаний: ' : 'Замечания уже актуальны: ') + fmt(reply.remarks));
      if (section !== 'actions') location.hash = 'actions';
    } else {
      notify('Добавлено записей: ' + fmt(reply.records) + (reply.stages ? ' · этапов PDM: ' + fmt(reply.stages) : ''));
    }
  } catch (issue) { notify(issue.message,true); }
  finally { $('#import').disabled=false; $('#file').value=''; }
};
$('#operator').value = localStorage.getItem('journal-operator') || '';
$('#operator').onchange = event=>localStorage.setItem('journal-operator',event.target.value.trim());
document.querySelectorAll('[data-icon]').forEach(node=>{node.innerHTML=icon(node.dataset.icon);});
window.addEventListener('hashchange',route);
route();
refresh().catch(issue=>{$('#main').textContent=issue.message;});
