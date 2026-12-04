(() => {
  const api = acquireVsCodeApi();
  for (const button of document.querySelectorAll('button[data-page]')) {
    button.addEventListener('click', () => api.postMessage({ action: 'scanPage', page: Number(button.dataset.page) }));
  }
})();
