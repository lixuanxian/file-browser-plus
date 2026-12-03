const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { isSilk, decode } = require('silk-wasm');

function wave(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

async function convert({ bytes, video, ext }) {
  if (isSilk(bytes)) {
    const { getDuration } = require('silk-wasm');
    if (getDuration(bytes) > 300000) throw new Error('SILK voice notes support up to five minutes.');
    return { mime: 'audio/wav', bytes: wave((await decode(bytes, 24000)).data) };
  }
  // The single-thread browser build uses a worker location even with its WASM provided in memory.
  globalThis.self = { location: { href: 'file:///file-browser-plus-media.js' } };
  const core = await require('@ffmpeg/core')({ wasmBinary: readFileSync(join(__dirname, 'ffmpeg-core.wasm')) });
  const input = 'input.' + ext.replace(/[^a-z0-9]/g, '');
  core.FS.writeFile(input, bytes);
  core.setTimeout(60000);
  const target = video ? 'preview.mp4' : 'preview.wav';
  const args = video ? ['-map','0:v:0','-map','0:a:0?','-t','90','-vf',
    'scale=w=min(960\\,iw):h=min(540\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
    '-c:v','libx264','-preset','ultrafast','-crf','28','-pix_fmt','yuv420p','-threads','1','-c:a','libmp3lame','-ac','2','-b:a','96k','-movflags','+faststart']
    : ['-map','0:a:0','-t','300','-vn','-ac','2','-ar','32000','-c:a','pcm_s16le'];
  // The in-memory codec has no network protocols or mounted host directories.
  core.exec('-protocol_whitelist','file,pipe','-i',input,...args,'-fs','64000000',target);
  if (core.ret !== 0) throw new Error('This recording could not be decoded within the preview limits.');
  return { mime: video ? 'video/mp4' : 'audio/wav', bytes: core.FS.readFile(target) };
}

convert(workerData).then(result => parentPort.postMessage({ result }, [result.bytes.buffer]),
  error => parentPort.postMessage({ error: String(error.message || error) }));
