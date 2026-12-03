// Folder and tab players share the same handoff and codec behavior.
function attachPlayback(api, player, status, codec) {
  const zh = document.documentElement.lang.startsWith('zh');
  const tr = (en, cn) => zh ? cn : en;
  const playButton = document.getElementById('resume');
  playButton.onclick = () => { if (granted) resume(); else claim(); };
  let track, converted, decoding = false, granted = false, request = 0, offset = 0;
  function claim() { api.postMessage({ action: 'playClaim', request: ++request }); }
  function resume() {
    if (!granted || decoding) return;
    player.play().catch(error => {
      if (error.name === 'NotAllowedError' && granted) playButton.hidden = false;
    });
  }
  function fallback() {
    if (!track || decoding) return;
    if (converted) { status.textContent = tr('Cannot play recording.', '无法播放录音。'); return; }
    decoding = true;
    codec.disabled = true;
    status.textContent = tr('Decoding recording…','正在解码…');
    api.postMessage({ action: 'decode', track });
  }
  function clear() {
    player.pause();
    playButton.hidden = true;
    granted = decoding = false;
    ++request;
    if (converted) URL.revokeObjectURL(converted);
    converted = undefined;
    codec.disabled = false;
    status.textContent = '';
  }
  function load(item) {
    clear();
    track = item.track;
    offset = item.offset || 0;
    player.src = item.url;
    if (item.autoplay !== 'false') claim();
  }
  player.addEventListener('loadedmetadata', () => {
    if (offset > 0 && offset < player.duration) player.currentTime = offset;
    offset = 0;
  });
  player.addEventListener('play', () => {
    playButton.hidden = true;
    if (!granted) { player.pause(); claim(); }
  });
  player.addEventListener('error', fallback);
  codec.onclick = () => { offset = player.currentTime; claim(); fallback(); };
  window.addEventListener('message', ({data: msg}) => {
    if (msg?.type === 'pausePlayback') {
      ++request;
      granted = false;
      player.pause();
      api.postMessage({ action: 'pausedAck', sequence: msg.sequence });
    } else if (msg?.type === 'playGranted' && msg.request === request) {
      granted = true;
      resume();
    } else if (msg?.type === 'decode' && msg.track === track) {
      decoding = false;
      if (msg.error) { status.textContent = msg.error; codec.disabled = false; return; }
      converted = URL.createObjectURL(new Blob([msg.bytes], { type: msg.mime }));
      player.src = converted;
      status.textContent = player.tagName === 'VIDEO' ? tr('Converted preview · up to 90 seconds','转码预览 · 最多 90 秒') : tr('Converted preview · up to 5 minutes','转码预览 · 最多 5 分钟');
      resume();
    } else if (msg?.type === 'startPlayback') {
      if (msg.offset >= 0 && Number.isFinite(player.duration)) player.currentTime = Math.min(msg.offset, player.duration);
      claim();
    }
  });
  window.addEventListener('pagehide', clear);
  return { load, toggle() { if (player.paused) claim(); else player.pause(); } };
}
if (document.querySelector('main.player-view')) {
  const api = acquireVsCodeApi();
  const player = document.querySelector('audio,video');
  attachPlayback(api, player, document.getElementById('play-status'), document.getElementById('compatibility')).load(player.dataset);
}
