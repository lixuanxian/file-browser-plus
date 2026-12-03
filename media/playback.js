(() => {
  const api = acquireVsCodeApi();
  const player = document.querySelector('audio,video');
  const status = document.querySelector('[role=status]');
  const button = document.querySelector('#compatibility');
  let requested = false;
  let converted;
  function fallback() {
    if (requested) {
      if (converted) status.textContent = status.dataset.failed;
      return;
    }
    requested = true;
    button.disabled = true;
    status.textContent = status.dataset.loading;
    api.postMessage({ action: 'decode' });
  }
  button.addEventListener('click', fallback);
  player.addEventListener('error', fallback);
  window.addEventListener('message', event => {
    const msg = event.data;
    if (msg?.type !== 'decode') return;
    if (msg.error) {
      status.textContent = status.dataset.failed + ' ' + msg.error;
      requested = false;
      button.disabled = false;
      return;
    }
    converted = URL.createObjectURL(new Blob([msg.bytes], { type: msg.mime }));
    player.src = converted;
    status.textContent = status.dataset.limit;
    player.load();
  });
  if (player.error) fallback();
  window.addEventListener('pagehide', () => { if (converted) URL.revokeObjectURL(converted); });
})();
