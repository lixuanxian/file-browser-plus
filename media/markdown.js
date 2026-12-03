const api = acquireVsCodeApi();
document.addEventListener('click', event => {
  const link = event.target.closest('a[data-local-link]');
  if (link) {
    event.preventDefault();
    api.postMessage({ action: 'openLink', index: Number(link.dataset.localLink) });
  }
});
