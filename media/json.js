(() => {
  const api = acquireVsCodeApi();
  const tree = document.getElementById('tree');
  const zh = document.documentElement.lang.startsWith('zh');
  document.getElementById('source').onclick = () => api.postMessage({action:'text'});
  if (!tree) return;
  function node(key, value, open = false) {
    const title = document.createElement('span');
    title.className = 'json-key';
    title.textContent = key == null ? '$' : key;
    if (value === null || typeof value !== 'object') {
      const row = document.createElement('div');
      row.className = 'json-leaf';
      const token = document.createElement('span');
      token.className = 'json-' + typeof value;
      const text = typeof value === 'bigint' ? String(value) : JSON.stringify(value);
      token.textContent = text.length > 512 ? text.slice(0,512) + '…' : text;
      row.append(title, '  ', token);
      if (text.length > 512) {
        const more = document.createElement('button');
        more.textContent = zh ? '显示完整值' : 'Show full value';
        more.onclick = () => { token.textContent = text; more.remove(); };
        row.append(' ', more);
      }
      return row;
    }
    const branch = document.createElement('details');
    const heading = document.createElement('summary');
    const children = document.createElement('div');
    const array = Array.isArray(value);
    const keys = array ? undefined : Object.keys(value);
    const count = keys?.length ?? value.length;
    const summary = document.createElement('span');
    summary.className = 'json-count';
    summary.textContent = array ? '[' + count + ']' : '{' + count + '}';
    heading.append(title, ' ', summary);
    branch.append(heading, children);
    let cursor = 0;
    function batch() {
      const end = Math.min(cursor + 100, count);
      const part = document.createDocumentFragment();
      for (; cursor < end; cursor++) {
        const key = array ? cursor : keys[cursor];
        part.append(node(String(key), value[key]));
      }
      if (cursor < count) {
        const more = document.createElement('button');
        more.textContent = zh ? '显示更多' : 'Show more';
        more.onclick = () => { more.remove(); batch(); };
        part.append(more);
      }
      children.append(part);
    }
    branch.ontoggle = () => {
      if (branch.open && !children.childElementCount) batch();
      else if (!branch.open) { children.replaceChildren(); cursor = 0; }
    };
    branch.open = open;
    return branch;
  }
  window.addEventListener('message', ({data}) => {
    if (data?.type !== 'json') return;
    try {
      const preciseInteger = (_key, val, context) =>
        typeof val === 'number' && !Number.isSafeInteger(val) && /^-?\d+$/.test(context?.source ?? '') ? BigInt(context.source) : val;
      const value = /[0-9]{16}/.test(data.text) ? JSON.parse(data.text, preciseInteger) : JSON.parse(data.text);
      tree.replaceChildren(node(null, value, true));
    } catch (error) { tree.textContent = (zh ? 'JSON 格式错误。' : 'Invalid JSON. ') + error.message; }
  });
  api.postMessage({ action: 'json' });
})();
