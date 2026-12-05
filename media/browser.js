(() => {
  const api = acquireVsCodeApi();
  const el = id => document.getElementById(id);
  const chinese = document.documentElement.lang.startsWith('zh');
  const player = document.querySelector('audio');
  const playback = attachPlayback(api, player, el('play-status'), el('compatibility'));
  let track, trackName, trackLocation;
  el('popout').onclick = () => api.postMessage({ action: 'popout', offset: player.currentTime });
  function markPlaying() {
    el('transport-state').textContent = player.ended ? (chinese ? '已结束' : 'Finished') : player.paused ? (chinese ? '已暂停' : 'Paused') : (chinese ? '正在播放' : 'Playing');
    for (const row of el('rows').children) row.classList.toggle('playing', !player.paused && state?.location === trackLocation && row.dataset.name === trackName);
  }
  player.addEventListener('play', markPlaying);
  player.addEventListener('pause', markPlaying);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let state;
  let selected;
  let sort = 'name';
  let direction = 1;
  let limit = 150;
  const send = (action, index) => api.postMessage({ action, index, version: state?.version });

  function controls() {
    const index = state.rows.findIndex(row => row.name === selected);
    el('previewWith').disabled = index < 0 || state.rows[index].directory;
    el('delete').disabled = index < 0 || !state.writable || state.protectedNames.includes(selected);
    el('newFolder').disabled = !state.writable;
    return index;
  }

  function select(name) {
    selected = name;
    for (const row of el('rows').children) row.classList.toggle('selected', row.dataset.name === name);
    controls();
  }

  function render() {
    if (!state) return;
    const query = el('filter').value.toLocaleLowerCase();
    const matching = state.rows.map((row, index) => ({ ...row, index })).filter(row => row.name.toLocaleLowerCase().includes(query));
    if (!matching.some(row => row.name === selected)) selected = undefined;
    matching.sort((a, b) => Number(b.directory) - Number(a.directory) || direction *
      (sort === 'name' ? collator.compare(a.name, b.name) : (a[sort] ?? -1) - (b[sort] ?? -1)) || collator.compare(a.name, b.name));
    const focused = document.activeElement.closest('#rows tr')?.dataset.name;
    const fragment = document.createDocumentFragment();
    for (const row of matching.slice(0, limit)) {
      const tr = document.createElement('tr');
      tr.dataset.name = row.name;
      tr.classList.toggle('selected', row.name === selected);
      const td = tr.insertCell();
      const button = document.createElement('button');
      button.className = row.directory ? 'entry folder' : 'entry file';
      button.dataset.kind = row.kind;
      button.setAttribute('aria-label', row.name);
      button.textContent = row.name;
      button.addEventListener('focus', () => select(row.name));
      button.addEventListener('click', () => send('open', row.index));
      td.append(button);
      for (const text of [row.directory ? row.kind : (row.name.match(/\.([^.]+)$/)?.[1].toUpperCase() ?? row.kind), row.displaySize ?? '—', row.modified ? date.format(row.modified) : '—']) tr.insertCell().textContent = text;
      tr.addEventListener('click', () => select(row.name));
      fragment.append(tr);
    }
    el('rows').replaceChildren(fragment);
    markPlaying();
    if (focused) [...el('rows').children].find(tr => tr.dataset.name === focused)?.querySelector('button').focus({ preventScroll: true });
    el('more').hidden = matching.length <= limit;
    el('status').textContent = state.error || (matching.length ? (chinese ? matching.length + ' 项' : matching.length + (matching.length === 1 ? ' item' : ' items')) :
      query ? (chinese ? '没有匹配的条目' : 'No matching items') : (chinese ? '空文件夹' : 'Empty folder'));
    for (const btn of document.querySelectorAll('[data-sort]')) btn.parentNode.setAttribute('aria-sort',
      btn.dataset.sort === sort ? direction > 0 ? 'ascending' : 'descending' : 'none');
    controls();
  }

  document.addEventListener('keydown', event => {
    if (!state || event.defaultPrevented || event.target.closest('input, textarea')) return;
    const buttons = [...el('rows').querySelectorAll('button.entry')];
    const index = buttons.indexOf(document.activeElement);
    if (!event.altKey && index >= 0 && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1);
      buttons[Math.min(buttons.length-1,Math.max(0,next))].focus();
    } else if (event.altKey && event.key === 'ArrowLeft' && state.canBack) send('back');
    else if (event.altKey && event.key === 'ArrowRight' && state.canForward) send('forward');
    else if (event.altKey && event.key === 'ArrowUp' && state.canUp) send('up');
    else if (event.key === 'Delete' && index >= 0 && !el('delete').disabled) send('delete', controls());
    else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'n' && state.writable) send('newFolder');
    else return;
    event.preventDefault();
  });

  for (const id of ['back','forward','up','refresh','newFolder']) el(id).addEventListener('click', () => send(id));
  for (const id of ['previewWith','inspect','delete']) el(id).addEventListener('click', () => { if (state) send(id, controls()); });
  for (const button of document.querySelectorAll('[data-sort]')) button.addEventListener('click', () => {
    direction = sort === button.dataset.sort ? -direction : button.dataset.sort === 'name' ? 1 : -1;
    sort = button.dataset.sort;
    render();
  });
  el('more').addEventListener('click', () => { limit += 150; render(); });
  el('filter').addEventListener('input', () => { limit = 150; render(); });
  window.addEventListener('message', event => {
    const next = event.data;
    if (next?.type === 'inlineAudio') {
      if (track === next.track) playback.toggle();
      else {
        track = next.track;
        trackName = next.name;
        trackLocation = state.location;
        el('track-name').textContent = next.name;
        document.querySelector('.dock').hidden = false;
        playback.load(next);
      }
      return;
    }
    if (!Array.isArray(next?.rows) || state && next.version < state.version) return;
    if (next.location !== state?.location) { limit = 150; selected = undefined; el('filter').value = ''; }
    state = next;
    el('folder-title').textContent = next.crumbs.at(-1);
    el('back').disabled = !state.canBack;
    el('forward').disabled = !state.canForward;
    el('up').disabled = !state.canUp;
    el('crumbs').replaceChildren(...state.crumbs.map((name, index) => {
      const button = document.createElement('button');
      button.textContent = name;
      button.addEventListener('click', () => send('crumb', index));
      if (index === state.crumbs.length - 1) button.setAttribute('aria-current','location');
      return button;
    }));
    render();
  });
  send('ready');
})();
