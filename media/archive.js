(() => {
  const api = acquireVsCodeApi();
  const view = document.querySelector('.archive-view');
  view.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !view.contains(button)) return;
    const token = view.dataset.token;
    if (button.hasAttribute('data-parent')) api.postMessage({ action: 'parent', token });
    else if (button.hasAttribute('data-preview-with'))
      api.postMessage({ action: 'previewWith', index: Number(button.dataset.previewWith), token });
    else if (button.hasAttribute('data-entry'))
      api.postMessage({ action: 'member', index: Number(button.dataset.entry), token });
  });
})();
