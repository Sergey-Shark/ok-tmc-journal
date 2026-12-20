'use strict';

const pdmFields = ['№ акта НП','Имя файла','Начало этапа','Завершение этапа','Комментарий (обзор)',
  'Комментарий','Переход','Состояние','Пользователь','Дней на этапе','Минут на этапе','Дней согласования'];
const decisionNames = ['Допустить','Брак','На согласовании','Прочие решения','Без решения'];
const decisionColors = ['#289474','#e36b53','#e5a645','#6682bf','#a9b5c8'];
const categoryColors = ['#a69bfb','#eeba61','#63c7a6','#77a9ef','#e58880','#c487bf',
  '#71c9d6','#d2a27c','#a5c67b','#9c9baf','#667696'];
const operationFields = [[12,'Вид производственной операции'],[13,'№ производственной операции'],
  [17,'Участок'],[11,'Назначение'],[2,'Наименование ТМЦ']];
const codeGroups = ['Код дефекта НП','Код причины НП'];
let reportChoice = '';
let auditLog = [];
let codeGroup = 0;
let codeSearch = '';
let staffGroup = 'otk';

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const name = key(item);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return groups;
}

const npSum = items => items.reduce((sum,row) => sum + number(row.values[20]),0);
function actNumber(value) {
  const name = String(value ?? '').trim().toUpperCase();
  if (/^ОК-\d+\/\d{2}$/.test(name)) return name;
  const match = name.match(/(?:^|[^\d])(\d+)\s*[-–—/]\s*(20\d{2}|\d{2})(?!\d)/);
  if (match) return String(Number(match[1])) + '-' + match[2].slice(-2);
  return name.replace(/^№\s*/, '').replace(/[–—]/g,'-').replace(/\s+/g,'');
}
const newestFirst = (a,b) => b.values[1].localeCompare(a.values[1]) || b.id-a.id;

function reportTable(headers, lines) {
  // Длинные записи замечаний, мер и истории PDM читаются по одной записи.
  if (headers.length > 10 && lines.length) {
    return '<div class="report-scroll report-entries" tabindex="0">'+lines.map(line=>
      '<dl>'+line.map((value,i)=>'<div><dt>'+escape(headers[i])+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>'
    ).join('')+'</div>';
  }
  return lines.length ? '<div class="table-scroll report-scroll"><table><thead><tr>' +
    headers.map(title=>'<th>' + escape(title) + '</th>').join('') + '</tr></thead><tbody>' +
    lines.map(line=>'<tr>' + line.map(cell=>'<td>' + cell + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>' : empty();
}

function reportCard(title, subtitle, content, action = '') {
  return '<article class="card chart-card"><div class="card-heading"><div><h2>' + title + '</h2><p>' + subtitle +
    '</p></div>' + action + '</div>' + content + '</article>';
}

function reportRank(entries, links = false, colors = decisionColors) {
  const max = Math.max(1,...entries.map(([,parts])=>parts.reduce((a,b)=>a+b,0)));
  return entries.length ? '<div class="report-ranks">' + entries.map(([name,parts,key]) => {
    const total = parts.reduce((a,b)=>a+b,0);
    const label = '<span class="rank-label" title="' + escape(name) + '">' + escape(name) + '</span>';
    return '<div class="report-rank">' + (links ? '<button class="text-button" data-report-choice="' + escape(key) +
      '" title="' + escape(name) + '">' + label + '</button>' : label) +
      '<span class="rank-track">' + parts.map((value,i)=>'<i title="' + fmt(value) + '" style="width:' +
      100*value/max + '%;background:' + (parts.length===1 ? reportColors[0] : colors[i]) + '"></i>').join('') +
      '</span><b>' + fmt(total) + '</b></div>';
  }).join('') + '</div>' : empty();
}

function categoricalChart(entries, colors, unit) {
  if (!entries.length) return empty();
  const total = entries.reduce((sum,[,count])=>sum+count,0);
  const positive = entries.reduce((sum,[,count])=>sum+Math.max(count,0),0);
  const pct = new Intl.NumberFormat('ru-RU',{style:'percent',maximumFractionDigits:1});
  let progress = 0;
  const gradient = entries.map(([,count],i)=>{
    const from = progress;
    progress += positive ? 100*Math.max(count,0)/positive : 0;
    return colors[i%colors.length] + ' ' + from + '% ' + progress + '%';
  });
  const labels = entries.map(([name,count],i)=>'<div title="' + escape(name) + '"><span><i style="background:' +
    colors[i%colors.length] + '"></i>' + '<em>' + escape(name) + '</em></span><b>' + fmt(count) + '</b><small>' +
    pct.format(total ? count/total : 0) + '</small></div>');
  return '<div class="donut-chart"><div class="donut-composition"><div class="donut" role="img" aria-label="' + escape(entries.map(([n,v])=>n + ' ' + fmt(v)).join(', ')) +
    '" style="background:' + (positive ? 'conic-gradient(' + gradient.join(',') + ')' : 'var(--border)') + '"><div><strong>' +
    fmt(total) + '</strong><span>' + unit + '</span></div></div><div class="donut-legend">' + labels.join('') + '</div></div></div>';
}

function categoryTop(entries, limit) {
  const top = entries.slice(0,limit);
  if (entries.length > limit) top.push(['Прочие', entries.slice(limit).reduce((sum,[,n])=>sum+n,0)]);
  return top;
}

function reportOptions(options, active) {
  return '<div class="report-switch">' + options.map(([key,label])=>'<button class="button ' +
    (String(key)===String(active) ? 'primary' : 'secondary') + '" data-report-mode="' + escape(key) +
    '" aria-pressed="' + (String(key)===String(active)) + '">' + label + '</button>').join('') + '</div>';
}

function editLink(row, label = 'Открыть') {
  return '<button class="text-button" data-edit="' + row.id + '">' + escape(label) + '</button>';
}

function actReport(items) {
  const grouped = groupBy(items.filter(row=>actNumber(row.values[44])),row=>actNumber(row.values[44]));
  const acts = [...grouped].map(([key,records])=>{
    const ordered = [...records].sort(newestFirst);
    const decisionRow = ordered.find(row=>normalize(row.values[47]));
    const decision = normalize(decisionRow?.values[47]);
    const decisionIndex = !decision ? 4 : decision === 'допустить' ? 0 : decision === 'брак' ? 1 :
      decision === 'на согласовании' ? 2 : 3;
    return {key, records:ordered, date:ordered.at(-1).values[1], decision:decisionRow?.values[47] || 'Без решения', decisionIndex};
  }).sort((a,b)=>b.date.localeCompare(a.date) || a.key.localeCompare(b.key,'ru',{numeric:true}));
  const actCounts = list => decisionNames.map((_,i)=>list.filter(act=>act.decisionIndex===i).length);
  const monthly = [...groupBy(acts,act=>act.date.slice(0,7))].reverse();
  const byProduct = new Map();
  for (const act of acts) {
    for (const product of new Set(act.records.map(row=>String(row.values[2] || 'Без наименования')))) {
      if (!byProduct.has(product)) byProduct.set(product,Array(5).fill(0));
      byProduct.get(product)[act.decisionIndex]++;
    }
  }
  const products = [...byProduct].sort((a,b)=>b[1].reduce((x,y)=>x+y,0)-a[1].reduce((x,y)=>x+y,0)).slice(0,12);
  const counts = actCounts(acts);
  const metrics = [['box','Всего актов',acts.length],['check','Допустить',counts[0]],
    ['defects','Брак',counts[1]],['clock','На согласовании',counts[2]],['journal','НП по актам, шт.',npSum(acts.flatMap(a=>a.records))]];
  const kpis = '<div class="metrics">' + metrics.map(([symbol,label,value])=>'<article class="card metric"><div class="metric-head">' +
    '<span class="metric-icon blue">' + icon(symbol) + '</span>' + label + '</div><strong>' + fmt(value) + '</strong></article>').join('') + '</div>';
  const list = reportTable(['№ акта','Первая дата контроля','Решение','Записей','НП, шт.'],acts.map(act=>[
    '<button class="code-tag" data-report-choice="' + escape(act.key) + '" aria-pressed="' + (reportChoice===act.key) + '">' + escape(act.key) + '</button>',
    day(act.date),outcome(act.decision),fmt(act.records.length),fmt(npSum(act.records))
  ]));
  const selected = reportChoice ? acts.find(act=>act.key===reportChoice) : undefined;
  const records = selected ? selected.records : acts.flatMap(act=>act.records);
  const wanted = new Set(selected ? [selected.key] : acts.map(act=>act.key));
  const stages = data.stages.filter(([,act])=>wanted.has(actNumber(act)));
  return kpis + '<div class="chart-grid">' + reportCard('Динамика актов','По месяцу первой записи контроля в текущей выборке',
    legend(decisionNames,decisionColors) + reportRank(monthly.map(([key,list])=>[key.slice(5) + '.' + key.slice(0,4),actCounts(list)]))) +
    reportCard('Решения по актам','По одному последнему заполненному решению на номер акта',
      categoricalChart(decisionNames.map((name,i)=>[name,counts[i]]),decisionColors,'актов')) + '</div>' +
    '<div class="chart-grid">' + reportCard('Акты по ТМЦ','Один акт может относиться к нескольким наименованиям',reportRank(products)) +
    reportCard('Реестр актов','Выберите номер для детализации',list) + '</div>' +
    (selected ? '<div class="report-selection">Акт № ' + escape(selected.key) +
      ' <button class="button secondary" data-report-choice="">Сбросить выбор</button></div>' : '') +
    recordTable(records,true) + relatedRemarks(records) +
    reportCard('История согласования PDM','Этапы из листа «Этапы PDM» или введённые вручную',
      stages.length ? reportTable([...pdmFields,'Действие'],stages.map(([id,...row])=>[
        ...row.map(value=>escape(value || '—')), '<button class="text-button" data-stage="' + id + '">Открыть</button>'
      ])) : empty('Для выбранных актов этапы PDM ещё не внесены'),
      '<button class="button secondary" data-stage="new">' + icon('plus') + 'Этап PDM</button>');
}

function repeatReport(items) {
  const field = reportMode === 'causes' ? 'causes' : reportMode === 'operation' ? 'operation' : 'defects';
  const groups = new Map();
  for (const row of items) {
    const v = row.values;
    if (!v[2] || number(v[20]) <= 0) continue;
    const product = String(v[2]).trim();
    const purpose = String(v[11]).trim();
    const codes = field === 'operation' ? (v[13] ? [String(v[13])] : []) : row[field];
    for (const code of codes) {
      const key = JSON.stringify([normalize(product),code,field==='operation' ? normalize(purpose) : '']);
      if (!groups.has(key)) groups.set(key,{key,product,purpose,code,records:[],purposes:new Set()});
      const group = groups.get(key);
      group.records.push(row);
      if (purpose) group.purposes.add(normalize(purpose));
    }
  }
  const repeated = [...groups.values()].filter(group=>group.records.length>1).sort((a,b)=>b.records.length-a.records.length);
  const top = groups => [...groupBy(groups,group=>group.code)].map(([code,matches])=>[
    code,matches.reduce((sum,group)=>sum+group.records.length,0)]).sort((a,b)=>b[1]-a[1]);
  const different = repeated.filter(group=>group.purposes.size>1);
  const rows = repeated.map(group=>[
    '<button class="text-button" data-report-choice="' + escape(group.key) + '">' + escape(group.product) + '</button>',
    escape(group.code), field==='operation' ? escape(group.purpose || '—') : fmt(group.purposes.size),
    fmt(group.records.length)
  ]);
  const selected = repeated.find(group=>group.key===reportChoice);
  const details = selected ? selected.records : [...new Map(repeated.flatMap(group=>group.records).map(row=>[row.id,row])).values()];
  const charts = '<div class="chart-grid repeat-charts">' + reportCard(field==='operation' ? 'Повторения по № операции' : 'Повторяющиеся коды',
    'Топ-10 по количеству записей',categoricalChart(categoryTop(top(repeated),10),categoryColors,'записей с повторами')) +
    (field==='operation' ? reportCard('ТМЦ с повторами','Группы по ТМЦ, назначению и номеру операции',
      reportTable(['ТМЦ','№ операции','Назначение','Записей'],rows)) :
      reportCard('Повторения в разных назначениях','В группе указано минимум два разных назначения',
        filters[11] ? empty('Выбрано одно назначение производства') :
          categoricalChart(categoryTop(top(different),10),categoryColors,'записей с повторами'))) + '</div>';
  return reportOptions([['defects','Коды дефектов'],['causes','Коды причин'],['operation','Операции и назначения']],field) +
    charts + (field==='operation' ? '' : reportCard('ТМЦ с повторами',
      'Повторение — минимум две записи с тем же ТМЦ и кодом. В детализации запись учитывается один раз.',
      reportTable(['ТМЦ','Код','Назначений','Записей'],rows))) +
    (selected ? '<div class="report-selection">' + escape(selected.product + ' · ' + selected.code) +
      '<button class="button secondary" data-report-choice="">Сбросить выбор</button></div>' : '') + recordTable(details,true);
}

function operationReport(items) {
  const field = operationFields.some(([i])=>String(i)===reportMode) ? Number(reportMode) : 12;
  const groups = groupBy(items.filter(row=>number(row.values[20])>0),row=>String(row.values[field]));
  const entries = [...groups].map(([name,list])=>[name || 'Не указано',npSum(list),name || '~']).sort((a,b)=>b[1]-a[1]);
  const details = reportChoice ? groups.get(reportChoice==='~' ? '' : reportChoice) || [] : [...groups.values()].flat();
  return reportOptions(operationFields,field) + '<div class="chart-grid">' +
    reportCard('Количество НП по группам','Нажмите на группу для детализации',
      reportRank(entries.map(([name,count,key])=>[name,[count],key]),true)) +
    reportCard('Распределение НП','Пять крупнейших групп и прочие',
      categoricalChart(categoryTop(entries,5),categoryColors,'изделий с НП')) + '</div>' +
    (reportChoice ? '<div class="report-selection">' + escape(reportChoice==='~' ? 'Не указано' : reportChoice) +
      '<button class="button secondary" data-report-choice="">Сбросить выбор</button></div>' : '') + recordTable(details,true);
}

let productionRemarks = [];
let remarkStatus = '';

function indexRemarks(source, journal) {
  const acts = groupBy(journal.filter(row=>actNumber(row.values[44])),row=>actNumber(row.values[44]));
  productionRemarks = source.map(remark=>{
    const act = actNumber(remark.act);
    if (remark.entry) return {...remark,act,codeList:codes([remark.codes]),ids:[remark.entry],linkage:'Из карточки акта ОК'};
    const candidates = acts.get(act) || [];
    const mtp = normalize(remark.mtp);
    const codeList = codes([remark.codes]);
    const exact = candidates.filter(row=>
      (!mtp || normalize(row.values[9])===mtp) &&
      (!codeList.length || codeList.some(code=>row.defects.includes(code))));
    return {
      ...remark, act, codeList,
      ids: (exact.length ? exact : candidates).map(row=>row.id),
      linkage: exact.length && (mtp || codeList.length) ? 'Акт и реквизиты' :
        candidates.length ? 'По акту' : 'Связь не найдена'
    };
  });
}

function remarksFor(items, code = '') {
  const ids = new Set(items.map(row=>row.id));
  return productionRemarks.filter(remark=>
    (!code || remark.codeList.includes(code)) && remark.ids.some(id=>ids.has(id)));
}

function trackerLink(value) {
  if (!value) return '—';
  try {
    const url = new URL(value);
    if (url.protocol==='https:' || url.protocol==='http:') {
      return '<a class="text-button" href="' + escape(url.href) +
        '" target="_blank" rel="noopener noreferrer">Открыть задачу</a>';
    }
  } catch {
    return escape(value);
  }
  return escape(value);
}

function remarksTable(remarks) {
  const columns = ['№ замечания','Дата внесения','Акт НП','ДСЕ','№ МТП','Операция','Код','Замечание','Причина отклонения',
    'Технологические меры','Конструкторские меры','Ответственный','Срок','Результат','Статус','Tracker','Связь с ОК'];
  const textFields = ['designation','mtp','operation','codes','description','cause','technical','design','owner','deadline','result'];
  return reportTable(columns,[...remarks].sort((a,b)=>String(b.date).localeCompare(String(a.date))).map(remark=>[
    escape(remark.number || '—'), /^\d{4}-\d{2}-\d{2}$/.test(remark.date) ? day(remark.date) : escape(remark.date || '—'),
    escape(remark.act || '—'), ...textFields.map(key=>escape(remark[key] || '—')),
    outcome(remark.status || 'Не указан'), trackerLink(remark.tracker), escape(remark.linkage)
  ]));
}

function relatedRemarks(items, code = '') {
  const remarks = remarksFor(items,code);
  return reportCard('Корректирующие действия из замечаний',
    fmt(remarks.length) + ' замечаний по текущей выборке',
    productionRemarks.length ? remarksTable(remarks) :
      empty('Загрузите книгу «Замечания по производству. Качество производства» через «Импорт Excel».'));
}

function remarkStatusChart(remarks) {
  const statuses = [...groupBy(remarks,remark=>remark.status || 'Не указан')].map(([status,list])=>[status,list.length])
    .sort((a,b)=>b[1]-a[1]);
  return categoricalChart(statuses,decisionColors,'замечаний');
}

function remarksOverview(items) {
  const remarks = remarksFor(items);
  if (!remarks.length) return '';
  return reportCard('Статусы замечаний по производству',fmt(remarks.length) + ' замечаний по текущим фильтрам ОК',
    remarkStatusChart(remarks), '<a class="text-button" href="#actions">К реестру ' + icon('arrow') + '</a>');
}

function actionsReport(items) {
  const mode = ['manual','all','unlinked'].includes(reportMode) ? reportMode : 'source';
  const tabs = reportOptions([['source','Из книги замечаний'],['unlinked','Без связи с ОК'],
    ['manual','Введённые в журнале'],['all','Все несоответствия']],mode);
  if (mode==='source' || mode==='unlinked') {
    const selection = mode==='source' ? remarksFor(items) : productionRemarks.filter(remark=>!remark.ids.length);
    const statuses = [...groupBy(selection,remark=>remark.status || 'Не указан')].map(([status,list])=>[status,list.length])
      .sort((a,b)=>b[1]-a[1]);
    const filtered = remarkStatus ? selection.filter(remark=>(remark.status || 'Не указан')===remarkStatus) : selection;
    const select = '<label>Статус замечания<select id="remark-status"><option value="">Все</option>' +
      statuses.map(([status])=>'<option' + (status===remarkStatus ? ' selected' : '') + '>' + escape(status) + '</option>').join('') +
      '</select></label>';
    return tabs +
      (selection.length ? reportCard('Замечания по статусам',
        mode==='source' ? fmt(selection.length) + ' замечаний по отфильтрованным записям ОК' : fmt(selection.length) + ' замечаний без найденного акта',
        remarkStatusChart(selection)) : '') +
      reportCard('Реестр замечаний по производству',mode==='source' ?
        'Дата контроля и фильтры журнала применяются по связанным записям ОК' : 'Список всех замечаний, к которым не найден акт в журнале',
        productionRemarks.length ? remarksTable(filtered) :
          empty('Загрузите книгу «Замечания по производству. Качество производства» через «Импорт Excel».'),select);
  }
  const relevant = items.filter(row=>number(row.values[20])>0 || actNumber(row.values[44]));
  const records = mode==='all' ? relevant : relevant.filter(row=>row.values.slice(54,62).some(Boolean));
  return tabs + reportCard('Корректирующие действия в журнале','Данные хранятся в карточке записи операционного контроля',
      reportTable(['Дата','Акт НП','ТМЦ','Причина','Технологические меры','Конструкторские меры','Ответственный','Срок','Результат','Статус','Действие'],
        [...records].sort(newestFirst).map(row=>[day(row.values[1]),escape(row.values[44] || '—'),escape(row.values[2] || '—'),
          ...row.values.slice(54,61).map(value=>escape(value || '—')), editLink(row)])));
}

function deskReport(items) {
  const pending = items.filter(row=>normalize(row.values[47])==='на согласовании').sort(newestFirst);
  const today = new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'});
  const overdue = items.filter(row=>row.values[58] && row.values[58]<today && !/^(закрыт|выполнен)/.test(normalize(row.values[60])));
  const noCause = items.filter(row=>number(row.values[20])>0 && !row.causes.length);
  const queue = (title,summary,list,url) => reportCard(title,summary,
    reportTable(['Дата контроля','ТМЦ','Акт НП','Действие'],list.slice(0,8).map(row=>[
      day(row.values[1]),escape(row.values[2] || '—'),escape(row.values[44] || '—'),editLink(row)
    ])), '<a class="text-button" href="#' + url + '">Перейти ' + icon('arrow') + '</a>');
  return '<div class="chart-grid">' + queue('Акты на согласовании',fmt(pending.length) + ' записей',pending,'acts') +
    queue('Просроченные действия',fmt(overdue.length) + ' записей',overdue,'actions') + '</div>' +
    queue('Несоответствия без кода причины',fmt(noCause.length) + ' записей',noCause.sort(newestFirst),'causes');
}

function toolsReport() {
  const groups = [...codeGroups,...productionCatalogs.map(([,label])=>label)].map((label,i)=>[i,label]);
  groups.push(['staff','ФИО сотрудников']);
  if (data.participants) {
    groups.push(['participants','Участники актов и роли']);
    groups.push(['designers','Конструкторы ОИиР и КО']);
    groups.push(['deputies','ЗНУ']);
    if (codeGroup==='deputies') {
      const rows=data.participants.rows.filter(p=>p.roles.includes('deputy'));
      return reportOptions(groups,codeGroup)+reportCard('ЗНУ · Согласование мер',
        'Состав справочника определяется ролью заместителя начальника управления по производству.',
        reportTable(['ФИО','Должность','Подразделение'],rows.map(p=>[
          escape(p.name)+(p.id<0?' · нет учётной записи':''),escape(p.position),escape(p.department)])),
        data.user.role==='admin'?'<button class="button secondary" data-report-mode="participants">Изменить роли</button>':'');
    }
    if (codeGroup==='designers') return reportOptions(groups,codeGroup)+designerReport();
    if (codeGroup==='participants') return participantReport();
  }
  const source = codeGroups[codeGroup];
  const entries = Object.entries(data[source] || {}).filter(([code,label])=>normalize(code+' '+label).includes(normalize(codeSearch)))
    .sort(([a],[b])=>a.localeCompare(b,'ru',{numeric:true}));
  const catalog = productionCatalogs[codeGroup-codeGroups.length];
  const body = codeGroup==='staff' ? staffDirectoryReport() : catalog ? productionCatalogReport(catalog) :
    reportCard('Справочники кодов','Описания используются в формах и отчётах',
    '<input id="code-search" type="search" aria-label="Поиск кода" placeholder="Код или описание" value="' + escape(codeSearch) + '">' +
    reportTable(['Код','Описание','Действие'],entries.map(([code,label])=>[escape(code),escape(label),
      '<button class="text-button" data-dict="' + escape(code) + '">Изменить</button>'])),
    '<button class="button secondary" data-dict="new">' + icon('plus') + 'Добавить код</button>');
  return reportOptions(groups,codeGroup) + body +
    reportCard('Журнал изменений','Последние 200 действий в базе; имя оператора указывается вручную',
      reportTable(['Дата и время (UTC)','Оператор','Действие','Объект'],auditLog.map(row=>row.map(escape))),
      '<a class="button secondary" href="/api/backup">' + icon('download') + 'Резервная копия SQLite</a>');
}

function staffNames(group) {
  const people = (data.staff_directory || []).filter(directory=>!group || directory.key===group)
    .flatMap(directory=>directory.people.map(person=>person.name));
  return [...new Set(people)].sort((a,b)=>a.localeCompare(b,'ru'));
}

function nameDatalist(id,names) {
  return '<datalist id="'+id+'">'+names.map(name=>'<option value="'+escape(name)+'">').join('')+'</datalist>';
}

function staffDirectoryReport() {
  const groups = data.staff_directory || [];
  const group = groups.find(item=>item.key===staffGroup);
  if (!group) return empty('Справочники ФИО недоступны');
  const editable = group.key!=='accounts' && (!data.shared || ['engineer','head','admin'].includes(data.user?.role));
  const people = group.people.filter(person=>normalize([person.name,person.position,person.department].join(' '))
    .includes(normalize(codeSearch))).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  const controls = '<div class="staff-catalog-controls">'+
    '<label>Справочник<select id="staff-directory-group">'+groups.map(item=>'<option value="'+item.key+'"'+
      (item===group?' selected':'')+'>'+escape(item.label)+' · '+fmt(item.people.length)+'</option>').join('')+'</select></label>'+
    '<label>Поиск<input id="code-search" type="search" placeholder="ФИО, должность или подразделение" value="'+
      escape(codeSearch)+'"></label></div>';
  const table = people.length ? reportTable(['ФИО','Должность','Подразделение','Роли в ОК',...(editable?['Действие']:[])],
    people.map(person=>[escape(person.name),escape(person.position || '—'),escape(person.department || '—'),
      escape(person.roles.join(', ') || '—'),...(editable?['<button type="button" class="text-button" data-dict="'+
        person.id+'">Изменить</button>']:[])])) : empty('В этом списке нет записей по текущему поиску');
  return reportCard(group.label,group.key==='accounts'?'Именные учётные записи программы':'Справочник входного контроля',controls+table,editable?
    '<button type="button" class="button secondary" data-dict="new">'+icon('plus')+'Добавить сотрудника</button>':'');
}

function productionCatalogReport([key,label]) {
  const entries = (data.production_catalog?.[key] || []).filter(value=>normalize(value).includes(normalize(codeSearch)))
    .sort(catalogOrder);
  return reportCard(label,'Значения для формы заявки на контроль',
    '<input id="code-search" type="search" aria-label="Поиск значения" value="'+escape(codeSearch)+'">'+
    reportTable([taskFields[key]],entries.map(value=>[escape(value)])),
    !data.shared || ['engineer','head','admin'].includes(data.user?.role) ?
      '<button class="button secondary" data-dict="new">'+icon('plus')+'Добавить значение</button>' : '');
}

function auxiliaryDialog(title, body, save, {submitLabel='Сохранить',secondarySubmit=''}={}) {
  const dialog = $('#dialog');
  dialog.innerHTML = '<form><div class="dialog-heading"><h2>' + title +
    '</h2><button class="icon-button" type="button" aria-label="Закрыть">' + icon('close') +
    '</button></div><div class="dialog-body">' + body + '<div class="form-error" role="alert"></div></div>' +
    '<div class="dialog-foot"><button type="button" class="button secondary cancel">Отмена</button>' +
    (secondarySubmit?'<button type="submit" value="draft" class="button secondary">'+secondarySubmit+'</button>':'')+
    '<button type="submit" class="button primary">'+submitLabel+'</button></div></form>';
  dialog.querySelector('.icon-button').onclick = dialog.querySelector('.cancel').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = async event=>{
    event.preventDefault();
    const buttons = [...event.target.querySelectorAll('[type=submit]')];
    buttons.forEach(button=>{button.disabled=true;});
    try {
      await save(new FormData(event.target),event.submitter?.value);
      dialog.close();
      await refresh();
      notify('Изменения сохранены');
    } catch (issue) { dialog.querySelector('.form-error').textContent = issue.message; }
    finally { buttons.forEach(button=>{button.disabled=false;}); }
  };
  dialog.showModal();
}

function editStage(key) {
  const record = data.stages.find(([id])=>String(id)===key);
  const values = record?.slice(1) || [reportChoice];
  const controls = pdmFields.map((label,i)=>{
    const type = i >= 9 ? 'number' : i===2 || i===3 ? 'datetime-local' : 'text';
    const value = type==='datetime-local' ? String(values[i] || '').replace(' ','T').slice(0,16) : values[i];
    return '<label>' + label + '<input name="' + i + '" type="' + type + '" value="' +
      escape(value) + '"' + (i===0 ? ' required' : '') + (i>=9 ? ' min="0"' : '') +
      (i===8 ? ' list="pdm-staff"' : '') + '></label>';
  }).join('');
  auxiliaryDialog('Этап согласования PDM','<div class="form-grid">' + controls + '</div>'+nameDatalist('pdm-staff',staffNames()),async fields=>{
    const values = pdmFields.map((_,i)=>String(fields.get(i)).trim());
    if (values[2] && values[3] && values[3] < values[2]) throw Error('Завершение должно быть позже начала этапа');
    if (values[2] && values[3]) {
      const minutes = (Date.parse(values[3]+'Z')-Date.parse(values[2]+'Z'))/60000;
      values[9] ||= String(Math.floor(minutes/1440));
      values[10] ||= String(minutes);
    }
    await postJSON('stages' + (record ? '/' + record[0] : ''),values);
  });
}

function editDictionary(key) {
  if (codeGroup==='staff') {
    const group = data.staff_directory.find(item=>item.key===staffGroup);
    if (!group || group.key==='accounts') return;
    const person = group.people.find(item=>String(item.id)===key);
    auxiliaryDialog(escape(group.label),'<div class="form-grid">'+
      textField('ФИО','name',{value:person?.name,required:true,limit:160})+
      textField('Должность','position',{value:person?.position,limit:300})+
      textField('Подразделение','department',{value:person?.department,limit:300})+'</div>',
      fields=>postJSON('staff-directory',{...Object.fromEntries(fields),directory:group.key,id:person?.id}));
    return;
  }
  const catalog = productionCatalogs[codeGroup-codeGroups.length];
  if (catalog) {
    auxiliaryDialog(catalog[1],textField(taskFields[catalog[0]],'value',{required:true,limit:4000}),
      fields=>postJSON('production-catalog',[catalog[0],fields.get('value')]));
    return;
  }
  const name = codeGroups[codeGroup];
  const code = key==='new' ? '' : key;
  auxiliaryDialog(name,'<div class="form-grid"><label>Код<input required name="code" value="' + escape(code) + '"' +
    (code ? ' readonly' : '') + '></label><label>Описание<input required name="description" value="' +
    escape(data[name]?.[code] || '') + '"></label></div>', fields=>
      postJSON('dictionary',[name,fields.get('code'),fields.get('description')]));
}

async function refreshAudit() {
  try {
    auditLog = await (await request('audit')).json();
    if (section==='tools') render();
  } catch (error) { notify(error.message,true); }
}

function designerReport() {
  const people=data.participants.rows;
  const designers=people.filter(p=>p.roles.includes('design'));
  const leads=people.filter(p=>p.id>0 && p.roles.includes('designlead'));
  const managers=new Set(designers.map(p=>p.manager));
  const selected=managers.size===1?designers[0].manager:null;
  const admin=data.user.role==='admin';
  const chief='<label>Главный конструктор · ОИиР и КО <select disabled id="design-chief"><option value="">Выберите общего руководителя</option>'+
    leads.map(p=>'<option value="'+p.id+'" '+(selected===p.id?'selected':'')+'>'+escape(p.name)+'</option>').join('')+'</select></label>';
  const teams=['ОИиР','КО'];
  const tables=[...teams,''].map(team=>{
    const rows=designers.filter(p=>team?p.department===team:!teams.includes(p.department));
    if (!team && !rows.length) return '';
    return reportCard(team||'Уточните подразделение','Конструкторов · '+rows.length,reportTable(
      ['ФИО','Подразделение','Направление','Руководитель'],rows.map(p=>[
        escape(p.name)+(p.id<0?' · нет учётной записи':''),
        '<select disabled aria-label="Подразделение" data-designer="'+p.id+'">'+
        (team?'':'<option value="">Выберите отдел</option>')+
        teams.map(d=>'<option '+(p.department===d?'selected':'')+'>'+d+'</option>').join('')+'</select>',
        escape(p.techDirection||'Оба направления'),escape(leads.find(l=>l.id===p.manager)?.name||'Не назначен')
      ])));
  }).join('');
  return '<section id="design-directory">'+reportCard('Конструкторы ОИиР и КО',
    'Добавить сотрудника и назначить роли можно в справочнике «Участники актов и роли».',
    chief,admin?'<button class="button primary" data-design-edit>Изменить</button>':'')+tables+'</section>';
}

document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-design-edit]');
  if (!button) return;
  const root=button.closest('#design-directory');
  const chief=root.querySelector('#design-chief');
  if (chief.disabled) {
    root.querySelectorAll('select').forEach(el=>el.disabled=false);
    button.textContent='Сохранить';
    button.insertAdjacentHTML('beforebegin','<button class="button secondary" data-report-mode="designers">Отмена</button>');
    return;
  }
  const manager=Number(chief.value);
  if (!manager) return notify('Выберите главного конструктора',true);
  const rows=[];
  for (const select of root.querySelectorAll('[data-designer]')) {
    if (!select.value) return notify('Выберите подразделение каждого конструктора',true);
    const p=data.participants.rows.find(x=>x.id===Number(select.dataset.designer));
    if (p.department!==select.value || p.manager!==manager)
      rows.push({id:p.id,roles:p.roles,department:select.value,manager});
  }
  button.disabled=true;
  try {
    if (rows.length) await postJSON('act-people',{rows});
    await refresh();
    notify('Справочник конструкторов сохранён');
  } catch(err) {notify(err.message,true);button.disabled=false;}
});

function participantReport() {
  const {rows,roles,tips}=data.participants;
  const admin=data.user.role==='admin';
  const stages=actPhases.map(([name])=>name);
  const columns=['ФИО','Должность','Подразделение','Роли · наведите для подсказки','Направление и руководитель','E-mail для уведомлений'];
  const header='<div class="ap-line">'+columns.map(x=>'<b>'+x+'</b>').join('')+'</div>';
  const people=rows.map(p=>{
    const field=(key,label)=>'<input aria-label="'+label+'" name="'+key+'" type="'+(key==='email'?'email':'text')+
      '" disabled maxlength="300" value="'+escape(p[key])+'" placeholder="'+label+'">';
    const checks=Object.entries(roles).map(([key,title])=>'<label title="'+escape(tips[key])+'"><input type="checkbox" disabled name="roles" value="'+key+'" '+
      (p.roles.includes(key)?'checked':'')+'>'+escape(title)+'</label>').join('');
    const direction='<label class="ap-direction">Направление <select disabled name="techDirection">'+
      ['','КиГО','ЗРА'].map(d=>'<option value="'+d+'" '+(d===p.techDirection?'selected':'')+'>'+(d||'Оба направления')+'</option>').join('')+'</select></label>';
    const personSelect=(key,label)=>'<select disabled aria-label="'+label+'" name="'+key+'"><option value="">'+label+'</option>'+
      rows.filter(x=>x.id>0 && x.id!==p.id).map(x=>'<option value="'+x.id+'" '+(p[key]===x.id?'selected':'')+'>'+escape(x.name)+'</option>').join('')+'</select>';
    const links='<div class="ap-links">'+direction+personSelect('manager','Руководитель не назначен')+
      '<details><summary>'+(p.substitute?'Замещение · '+day(p.replaceFrom)+' – '+day(p.replaceTo):'Замещение')+'</summary>'+
      personSelect('substitute','Без замещения')+
      '<div>'+['replaceFrom','replaceTo'].map((k,i)=>'<label>'+(i?'По':'С')+'<input disabled type="date" name="'+k+'" value="'+escape(p[k]||'')+'"></label>').join('')+'</div></details></div>';
    return '<div class="ap-line" data-person="'+p.id+'"><div><b>'+escape(p.name)+'</b><small>'+
      (p.account==='admin'?'Администратор · все этапы':p.account?'Учётная запись ОК':'Нет учётной записи ОК')+'</small></div>'+
      field('position','Должность')+field('department','Подразделение')+'<div class="ap-checks">'+checks+'</div>'+links+field('email','E-mail')+'</div>';
  }).join('');
  return '<section id="act-people" class="ae"><div class="ae-bar"><button class="button secondary" data-report-mode="0">← Все справочники</button>'+
    '<h3>Участники актов и роли</h3><span>БП v.11 · '+rows.length+' сотрудников</span></div>'+
    '<div class="ae-note">Роли действуют только в актах ОК. Участники без учётной записи пока недоступны для назначения. '+
    'Добавить сотрудника можно в разделе «ФИО сотрудников» → «Участники актов».</div>'+
    '<div class="ap-stages">Этапы акта '+stages.map((s,i)=>'<span>'+(i+1)+'. '+s+'</span>').join('')+'</div>'+
    '<div class="ap-tools"><input type="search" placeholder="Поиск по ФИО и должности" id="ap-search">'+
    '<span>Роли защищены от случайных изменений</span>'+
    (admin?'<button class="button primary" data-people="edit">Изменить</button>':'<b>Просмотр</b>')+'</div>'+
    '<div class="ap-scroll">'+header+people+'</div></section>';
}

document.addEventListener('input',e=>{
  if (e.target.id!=='ap-search') return;
  const q=normalize(e.target.value);
  document.querySelectorAll('[data-person]').forEach(row=>{
    row.hidden=!normalize(row.firstElementChild.textContent+' '+row.querySelector('input').value).includes(q);
  });
});

function filterManagers(root) {
  const profiles=new Map([...root.querySelectorAll('[data-person]')].map(row=>[row.dataset.person,{
    roles:[...row.querySelectorAll('input:checked')].map(el=>el.value),
    direction:row.querySelector('[name=techDirection]').value
  }]));
  root.querySelectorAll('[data-person]').forEach(row=>{
    const person=profiles.get(row.dataset.person);
    for (const key of ['manager','substitute']) {
      const required=key==='manager'?['tech','design'].filter(r=>person.roles.includes(r)).map(r=>r+'lead'):
        ['techlead','designlead'].filter(r=>person.roles.includes(r));
      for (const option of row.querySelectorAll('[name='+key+'] option[value]:not([value=""])')) {
        const candidate=profiles.get(option.value);
        option.hidden=required.some(r=>!candidate.roles.includes(r)) ||
          !!(required.length && candidate.direction && person.direction!==candidate.direction);
      }
    }
  });
}

document.addEventListener('change',e=>{
  if (e.target.matches('#act-people [name=roles],#act-people [name=techDirection]')) filterManagers(e.target.closest('#act-people'));
});

document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-people]');
  if (!button) return;
  const root=button.closest('#act-people');
  if (button.dataset.people==='cancel') return render();
  if (button.dataset.people==='edit') {
    root.querySelectorAll('[data-person] input, [data-person] select').forEach(x=>x.disabled=false);
    filterManagers(root);
    button.dataset.people='save';
    button.textContent='Сохранить';
    button.insertAdjacentHTML('beforebegin','<button class="button secondary" data-people="cancel">Отмена</button>');
    root.querySelector('.ap-tools span').textContent='Можно выбрать несколько ролей';
    return;
  }
  const rows=[...root.querySelectorAll('[data-person]')].map(row=>({
    id:Number(row.dataset.person),
    manager:Number(row.querySelector('[name=manager]').value)||null,
    substitute:row.querySelector('input[value=techlead]:checked,input[value=designlead]:checked')?
      Number(row.querySelector('[name=substitute]').value)||null:null,
    replaceFrom:row.querySelector('[name=replaceFrom]').value,
    replaceTo:row.querySelector('[name=replaceTo]').value,
    techDirection:row.querySelector('[name=techDirection]').value,
    roles:[...row.querySelectorAll('input:checked')].map(x=>x.value),
    position:row.querySelector('[name=position]').value,
    department:row.querySelector('[name=department]').value,
    email:row.querySelector('[name=email]').value
  })).filter((p,i)=>{
    const old=data.participants.rows[i];
    return ['techDirection','manager','substitute','replaceFrom','replaceTo'].some(k=>(old[k]||'')!==(p[k]||'')) ||
      ['position','department','email'].some(k=>p[k]!==old[k]) || p.roles.length!==old.roles.length ||
      p.roles.some(key=>!old.roles.includes(key));
  });
  button.disabled=true;
  try {
    await postJSON('act-people',{rows});
    await refresh();
    notify('Роли сохранены');
  } catch(err) {notify(err.message,true);button.disabled=false;}
});
