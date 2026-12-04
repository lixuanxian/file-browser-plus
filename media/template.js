(() => {
  const api = acquireVsCodeApi();
  document.getElementById('render').addEventListener('click', () => {
    api.postMessage({ action: 'renderTemplate', json: document.getElementById('variables').value });
  });
  document.getElementById('reset').addEventListener('click', () => api.postMessage({ action: 'resetVariables' }));
})();
