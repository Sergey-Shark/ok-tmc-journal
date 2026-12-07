'use strict';

const pdmFields = ['№ акта НП','Имя файла','Начало этапа','Завершение этапа','Комментарий (обзор)',
  'Комментарий','Переход','Состояние','Пользователь','Дней на этапе','Минут на этапе','Дней согласования'];
const decisionNames = ['Допустить','Брак','На согласовании','Прочие решения','Без решения'];
const decisionColors = ['#289474','#e36b53','#e5a645','#6682bf','#a9b5c8'];
const operationFields = [[12,'Вид производственной операции'],[13,'№ производственной операции'],
  [17,'Участок'],[11,'Назначение'],[2,'Наименование ТМЦ']];
const codeGroups = ['Код дефекта НП','Код причины НП'];
let reportChoice = '';
let auditLog = [];
let codeGroup = 0;
let codeSearch = '';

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
const actNumber = value => String(value ?? '').trim().toUpperCase().replace(/^№\s*/, '').replace(/[–—]/g,'-').replace(/\s+/g,'');
const newestFirst = (a,b) => b.values[1].localeCompare(a.values[1]) || b.id-a.id;

function reportTable(headers, lines) {
  return lines.length ? '<div class="table-scroll report-scroll"><table><thead><tr>' +
    headers.map(title=>'<th>' + escape(title) + '</th>').join('') + '</tr></thead><tbody>' +
    lines.map(line=>'<tr>' + line.map(cell=>'<td>' + cell + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>' : empty();
}

function reportCard(title, subtitle, content, action = '') {
  return '<article class="card chart-card"><div class="card-heading"><div><h2>' + title + '</h2><p>' + subtitle +
    '</p></div>' + action + '</div>' + content + '</article>';
}

function reportRank(entries, links = false) {
  const max = Math.max(1,...entries.map(([,parts])=>parts.reduce((a,b)=>a+b,0)));
  return entries.length ? '<div class="report-ranks">' + entries.map(([name,parts,key]) => {
    const total = parts.reduce((a,b)=>a+b,0);
    const label = '<span class="rank-label" title="' + escape(name) + '">' + escape(name) + '</span>';
    return '<div class="report-rank">' + (links ? '<button class="text-button" data-report-choice="' + escape(key) +
      '" title="' + escape(name) + '">' + label + '</button>' : label) +
      '<span class="rank-track">' + parts.map((value,i)=>'<i title="' + fmt(value) + '" style="width:' +
      100*value/max + '%;background:' + (parts.length===1 ? reportColors[0] : decisionColors[i]) + '"></i>').join('') +
      '</span><b>' + fmt(total) + '</b></div>';
  }).join('') + '</div>' : empty();
}

function categoricalChart(entries, colors, unit) {
  const total = entries.reduce((sum,[,count])=>sum+count,0);
  let progress = 0;
  const gradient = entries.map(([,count],i)=>{
    const from = progress;
    progress += total ? 100*count/total : 0;
    return colors[i%colors.length] + ' ' + from + '% ' + progress + '%';
  });
  const labels = entries.map(([name,count],i)=>'<div title="' + escape(name) + '"><span><i style="background:' +
    colors[i%colors.length] + '"></i>' + escape(name) + '</span><b>' + fmt(count) + '</b><small>' +
    (total ? Math.round(100*count/total) : 0) + '%</small></div>');
  return '<div class="donut" role="img" aria-label="' + escape(entries.map(([n,v])=>n + ' ' + fmt(v)).join(', ')) +
    '" style="background:' + (total ? 'conic-gradient(' + gradient.join(',') + ')' : '#e8eef6') + '"><div><strong>' +
    fmt(total) + '</strong><span>' + unit + '</span></div></div><div class="donut-legend">' + labels.join('') + '</div>';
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
    recordTable(records,true) +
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
  const charts = '<div class="chart-grid">' + reportCard(field==='operation' ? 'Повторения по № операции' : 'Повторяющиеся коды',
    'Топ-10 по количеству записей',categoricalChart(categoryTop(top(repeated),10),decisionColors,'записей с повторами')) +
    (field==='operation' ? reportCard('ТМЦ с повторами','Группы по ТМЦ, назначению и номеру операции',
      reportTable(['ТМЦ','№ операции','Назначение','Записей'],rows)) :
      reportCard('Повторения в разных назначениях','В группе указано минимум два разных назначения',
        categoricalChart(categoryTop(top(different),10),decisionColors,'записей с повторами'))) + '</div>';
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
      categoricalChart(categoryTop(entries,5),decisionColors,'изделий с НП')) + '</div>' +
    (reportChoice ? '<div class="report-selection">' + escape(reportChoice==='~' ? 'Не указано' : reportChoice) +
      '<button class="button secondary" data-report-choice="">Сбросить выбор</button></div>' : '') + recordTable(details,true);
}

function actionsReport(items) {
  const relevant = items.filter(row=>number(row.values[20])>0 || actNumber(row.values[44]));
  const open = relevant.filter(row=>row.values.slice(54,62).some(Boolean));
  const records = reportMode==='all' ? relevant : open;
  return reportOptions([['filled','С действиями'],['all','Все несоответствия']],reportMode==='all' ? 'all' : 'filled') +
    reportCard('Корректирующие действия','Данные хранятся в карточке записи операционного контроля',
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
  const groups = codeGroups.map((label,i)=>[i,label]);
  const source = codeGroups[codeGroup];
  const entries = Object.entries(data[source] || {}).filter(([code,label])=>normalize(code+' '+label).includes(normalize(codeSearch)))
    .sort(([a],[b])=>a.localeCompare(b,'ru',{numeric:true}));
  return reportOptions(groups,codeGroup) + reportCard('Справочники кодов','Описания используются в формах и отчётах',
    '<input id="code-search" type="search" aria-label="Поиск кода" placeholder="Код или описание" value="' + escape(codeSearch) + '">' +
    reportTable(['Код','Описание','Действие'],entries.map(([code,label])=>[escape(code),escape(label),
      '<button class="text-button" data-dict="' + escape(code) + '">Изменить</button>'])),
    '<button class="button secondary" data-dict="new">' + icon('plus') + 'Добавить код</button>') +
    reportCard('Журнал изменений','Последние 200 действий в базе; имя оператора указывается вручную',
      reportTable(['Дата и время (UTC)','Оператор','Действие','Объект'],auditLog.map(row=>row.map(escape))),
      '<a class="button secondary" href="/api/backup">' + icon('download') + 'Резервная копия SQLite</a>');
}

function auxiliaryDialog(title, body, save) {
  const dialog = $('#dialog');
  dialog.innerHTML = '<form><div class="dialog-heading"><h2>' + title +
    '</h2><button class="icon-button" type="button" aria-label="Закрыть">' + icon('close') +
    '</button></div><div class="dialog-body">' + body + '<div class="form-error" role="alert"></div></div>' +
    '<div class="dialog-foot"><button type="button" class="button secondary cancel">Отмена</button>' +
    '<button type="submit" class="button primary">Сохранить</button></div></form>';
  dialog.querySelector('.icon-button').onclick = dialog.querySelector('.cancel').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = async event=>{
    event.preventDefault();
    const button = event.target.querySelector('[type=submit]');
    button.disabled = true;
    try {
      await save(new FormData(event.target));
      dialog.close();
      await refresh();
      notify('Изменения сохранены');
    } catch (issue) { dialog.querySelector('.form-error').textContent = issue.message; }
    finally { button.disabled = false; }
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
      escape(value) + '"' + (i===0 ? ' required' : '') + (i>=9 ? ' min="0"' : '') + '></label>';
  }).join('');
  auxiliaryDialog('Этап согласования PDM','<div class="form-grid">' + controls + '</div>',async fields=>{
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
