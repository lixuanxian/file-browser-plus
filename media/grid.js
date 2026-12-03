(() => {
  const api = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const zh = document.documentElement.lang.startsWith('zh');
  const tr = (en, cn) => zh ? cn : en;
  const scroll = $('grid-scroll');
  let data, timer, id = 0, start = 0, column = 0, table = 0;
  const pageSize = () => $('size').value === 'auto' ? (scroll.clientHeight > (scroll.querySelector('tbody tr')?.offsetHeight || 27) * 50 ? 100 : 50) : Number($('size').value);
  let size = pageSize();
  function request() {
    clearTimeout(timer);
    scroll.setAttribute('aria-busy', 'true');
    $('range').textContent = tr('Loading…', '正在加载…');
    api.postMessage({ action: 'grid', id: ++id, size, table, start, column, query: $('search').value, full: !!$('full')?.checked });
  }
  function render(next) {
    data = next;
    start = data.start;
    column = data.column;
    table = data.table ?? 0;
    const select = $('dataset');
    select.replaceChildren(...data.available.map(item => new Option(item.name + (item.count == null ? '' : ' (' + item.count + ')'), String(item.id))));
    select.value = String(table);
    select.disabled = !data.available.length;
    const head = scroll.querySelector('thead');
    const header = document.createElement('tr');
    for (const [i, title] of ['#', ...data.columns].entries()) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = title;
      if (data.types?.[i-1]) {
        const type = document.createElement('small');
        type.textContent = data.types[i-1];
        cell.append(type);
      }
      header.append(cell);
    }
    head.replaceChildren(header);
    const body = document.createDocumentFragment();
    for (const [r, row] of data.rows.entries()) {
      const line = document.createElement('tr');
      const number = document.createElement('th');
      number.scope = 'row';
      number.textContent = data.numbers[r];
      line.append(number);
      for (let c = 0; c < data.columns.length; c++) {
        const cell = line.insertCell();
        const value = row[c];
        cell.textContent = value ?? 'NULL';
        cell.title = cell.textContent;
        if (value == null) cell.className = 'null';
      }
      body.append(line);
    }
    scroll.querySelector('tbody').replaceChildren(body);
    scroll.scrollTop = scroll.scrollLeft = 0;
    scroll.removeAttribute('aria-busy');
    $('empty').hidden = !!data.rows.length;
    $('empty').textContent = $('search').value ? tr('No matching rows', '没有匹配的行') : tr('No rows', '没有数据行');
    $('range').textContent = (data.total ? (start+1).toLocaleString() + '–' + (start+data.rows.length).toLocaleString() + ' / ' : '') + data.total.toLocaleString() + tr(' rows',' 行');
    const pages = Math.max(1, Math.ceil(data.total/size));
    $('pages').textContent = '/ ' + pages;
    $('page').max = pages;
    $('page').value = Math.floor(start / size) + 1;
    $('prev').disabled = start === 0;
    $('next').disabled = start + size >= data.total;
    $('column-tools').hidden = data.width <= 40;
    $('col-range').textContent = tr('Columns ', '列 ') + (column+1) + '–' + (column + data.columns.length);
    $('col-prev').disabled = !column;
    $('col-next').disabled = column + data.columns.length >= data.width;
  }
  $('search').addEventListener('input', () => {
    start = 0;
    ++id;
    clearTimeout(timer);
    timer = setTimeout(request, 200);
  });
  $('full')?.addEventListener('change', () => { start = column = 0; request(); });
  $('dataset').addEventListener('change', () => { table = Number($('dataset').value); start = column = 0; request(); });
  $('prev').onclick = () => { start = Math.max(0, start-size); request(); };
  $('next').onclick = () => { start += size; request(); };
  $('page').onchange = () => { start = (Math.max(1, Math.min(Number($('page').max), parseInt($('page').value) || 1))-1)*size; request(); };
  $('col-prev').onclick = () => { column = Math.max(0,column-40); request(); };
  $('col-next').onclick = () => { column += 40; request(); };
  function resize() {
    const next = pageSize();
    if (next !== size) { size = next; start = Math.floor(start/size)*size; request(); }
  }
  $('size').onchange = resize;
  new ResizeObserver(resize).observe(scroll);
  window.addEventListener('message', ({data: msg}) => {
    if (msg?.type !== 'grid' || msg.id !== id) return;
    if (msg.error) {
      scroll.removeAttribute('aria-busy');
      $('range').textContent = msg.error;
      return;
    }
    render(msg.result);
  });
  request();
})();
