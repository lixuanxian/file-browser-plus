const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');
const { previewKind } = require('../dist/formats');
const { renderMarkdown, renderHtml, localAsset } = require('../dist/markup');
const demo = path.resolve(__dirname, '../demo');
const resolve = parts => 'https://file.example/' + parts.join('/');
function worker(name, data) {
  return new Promise((resolve, reject) => {
    const job = new Worker(path.resolve(__dirname, '../dist', name + '.cjs'), { workerData: data });
    job.once('error', reject);
    job.once('message', msg => {
      void job.terminate();
      if (msg.error) reject(new Error(msg.error)); else resolve(msg.result);
    });
  });
}
function document(file, extra={}) {
  return worker('document-worker', { bytes: fs.readFileSync(path.join(demo, file)), kind: previewKind(file),
    ext: path.extname(file).slice(1), zh: false, ...extra });
}

test('file dispatch recognizes current formats regardless of case and leaves legacy Office in the editor', () => {
  for (const [file, kind] of Object.entries({ 'A.OPUS':'audio','A.SILK':'audio','A.GLB':'model','A.PSB':'photoshop',
    'A.DPS':'presentation','A.XLTM':'workbook','A.ODT':'opendocument','A.sqlite3':'sqlite','A.Parquet':'parquet' })) {
    assert.equal(previewKind(file), kind);
  }
  for (const ext of ['doc','xls','ppt','sxw','sxc','sxi']) assert.equal(previewKind('a.'+ext), undefined);
});

test('Markdown renders stable heading links, table, code and local images', () => {
  const source = fs.readFileSync(path.join(demo,'field-guide.md'),'utf8') + '\n## Depth readings\n';
  const html = renderMarkdown(source, resolve, 'Contents');
  for (const part of ['type="checkbox"','checked', 'hljs-attr','<table>','<pre>','<details>','id="depth-readings-1"','https://file.example/images/harbor.png']) assert.ok(html.includes(part));
});

test('Markdown links register only document-local file and folder targets', () => {
  const targets = [];
  const html = renderMarkdown('[Table](data/stations.csv) [Data](data/) [Top](#heading) [Outside](../external)', resolve,
    'Contents', parts => String(targets.push(parts)-1));
  assert.deepEqual(targets, [['data','stations.csv'],['data']]);
  assert.match(html,/data-local-link="0"/);
  assert.match(html,/data-local-link="1"/);
  assert.match(html,/href="#heading"/);
});

test('OOXML workbook formats dates, percentages and uncached formulas', async () => {
  const XLSX = require('xlsx');
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { WBProps: { date1904: true } };
  const sheet = XLSX.utils.aoa_to_sheet([[45000,0.28,11]]);
  sheet.A1.z = 'yyyy-mm-dd';
  sheet.B1.z = '0%';
  sheet.C1 = { t:'n', f:'4+7' };
  XLSX.utils.book_append_sheet(workbook,sheet,'Observations');
  const bytes = XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
  const html = await worker('document-worker',{bytes,kind:'workbook',ext:'xlsx',zh:false});
  assert.match(html,/2027-03-16/);
  assert.match(html,/28%/);
  assert.match(html,/=4\+7/);
});

test('large OpenDocument cell repetition stays within the output limit', () => {
  const { DOMParser } = require('@xmldom/xmldom');
  const { renderOdf } = require('../dist/odf');
  const { PreviewBudget } = require('../dist/office-xml');
  const xml = '<document><body><spreadsheet><table><table-row number-rows-repeated="300">' +
    '<table-cell number-columns-repeated="64"><p>' + 'a'.repeat(2048) + '</p></table-cell></table-row></table></spreadsheet></body></document>';
  const document = new DOMParser().parseFromString(xml,'application/xml');
  assert.throws(() => renderOdf(document,false,new PreviewBudget()),/output limit/);
});

test('static HTML keeps local styles and images and filters active or external content', () => {
  const html = renderHtml('<title>Page title</title><style>p{color:blue}</style><link rel="stylesheet" href="assets/a.css"><p>Hello</p><img src="assets/a.png"><script>unused()</script><form action="/"><input></form>', resolve);
  for (const value of ['<style>','assets/a.css','assets/a.png','<p>Hello</p>']) assert.ok(html.includes(value));
  for (const value of ['<script','unused()','<form','<input','Page title']) assert.ok(!html.includes(value));
  for (const value of ['../other.png','%2e%2e/other.png','https://example.org/i.png','//host/x','C:/a.png','/absolute.png']) {
    assert.equal(localAsset(value,resolve),undefined);
  }
  assert.equal(localAsset('a/../images/b%20c.png?x=1',resolve),'https://file.example/images/b c.png');
});

test('static HTML resolves local media and strips automatic playback', () => {
  const html = renderHtml('<audio autoplay src="audio/voice.opus"></audio><video poster="images/cover.png"><source src="video/a.webm"><track src="captions.vtt"></video><source src="https://elsewhere.example/remote">',resolve);
  assert.match(html,/controls/);
  for (const file of ['audio/voice.opus','images/cover.png','video/a.webm','captions.vtt']) assert.ok(html.includes(resolve(file.split('/'))));
  assert.ok(!html.includes('autoplay'));
  assert.ok(!html.includes('elsewhere'));
});

for (const file of ['office/survey.docx','office/soundings.xlsx','office/briefing.pptx','openoffice/field-notes.odt',
  'openoffice/stations.ods','openoffice/briefing.odp','openoffice/stations.odg','office/soundings.xlsb',
  'wps/harbor.wps','wps/soundings.et','wps/briefing.dps']) {
  test('packaged document reader displays ' + file, async () => {
    const html = await document(file);
    assert.match(html, /Channel/);
    if (/xls[xb]|ods|\.et$/.test(file)) assert.match(html, /<table>/);
    if (/pptx|odp|dps/.test(file)) {
      assert.equal(html.match(/<section>/g).length, 2);
      assert.ok(html.indexOf('Harbor survey') < html.indexOf('Channel'));
    }
  });
}

for (const file of ['data/stations.csv','data/stations.tsv','data/stations.parquet','data/survey.sqlite']) {
  test('data preview preserves values in ' + file, async () => {
    const html = await document(file);
    assert.match(html, /Channel/); assert.match(html, /Pier, east side/); assert.match(html, /Two passes\nverified/);
    if (file.endsWith('.sqlite')) assert.match(html, /<summary>stations<\/summary>/);
  });
}

test('SQLite preview preserves exact integers, empty-table columns and unmodified source bytes', async () => {
  const SQL = await require('sql.js')();
  const db = new SQL.Database();
  db.run('CREATE TABLE "Numbers "" in name"(n INTEGER); INSERT INTO "Numbers "" in name" VALUES(9007199254740993); CREATE TABLE empty_items(id TEXT)');
  const bytes = db.export(); db.close();
  const copy = Buffer.from(bytes);
  const html = await worker('document-worker',{bytes,kind:'sqlite',ext:'sqlite',zh:false});
  assert.match(html,/9007199254740993/);assert.match(html,/empty_items/);assert.match(html,/>id</);
  assert.deepEqual(Buffer.from(bytes),copy);
});

test('design archives return an embedded PNG from the real Sketch sample', async () => {
  const html = await document('design/depth-chart.sketch');
  assert.match(html,/data:image\/png;base64,iVBOR/);
});

for (const file of ['design/soundings.fig','design/soundings.xd']) {
  test(file + ' contains a decodable embedded artboard', async () => {
    const html = await document(file);
    const data = Buffer.from(/base64,([^"]+)/.exec(html)[1],'base64');
    assert.equal(data.readUInt32BE(16),460);
    assert.equal(data.readUInt32BE(20),260);
  });
}

test('illustrated documents preserve images and slide placement', async () => {
  const word = await document('office/illustrated-survey.docx');
  assert.match(word, /<em>Survey diagram<\/em>/);
  assert.match(word, /<img class="office-image"[^>]+data:image\/png;base64/);
  const deck = await document('office/illustrated-briefing.pptx');
  assert.equal((deck.match(/<svg class="office-page"/g) ?? []).length,2);
  assert.match(deck, /<image x="[^"]+" y="[^"]+" width="[^"]+" height="[^"]+" href="data:image\/png;base64/);
  const drawing = await document('openoffice/stations.odg');
  assert.match(drawing, /<rect [^>]*fill="#[0-9A-Fa-f]{6}"/);
  assert.match(drawing, /Channel 9 m/);
});

test('invalid containers report a readable preview error', async () => {
  for (const kind of ['sqlite','parquet','word','designArchive']) {
    await assert.rejects(worker('document-worker',{bytes:Buffer.from('invalid input'),kind,ext:'db',zh:false}), Error);
  }
});

for (const name of ['voice-note.opus','voice-note.amr','station-chimes.m4a','chat-note.silk','chat-voice.aud','mobile-recording.caf','mobile-voice.3ga']) {
  test('bundled audio decoder produces PCM for '+name, async () => {
    const result = await worker('media-worker',{bytes:fs.readFileSync(path.join(demo,'audio',name)),ext:path.extname(name).slice(1),video:false});
    const bytes=Buffer.from(result.bytes);
    assert.equal(result.mime,'audio/wav');assert.equal(bytes.toString('ascii',0,4),'RIFF');
    assert.equal(bytes.toString('ascii',8,12),'WAVE');assert.ok(bytes.length>32000);
    const data = bytes.indexOf('data', 36, 'ascii');
    assert.ok(data >= 36);
    let peak = 0;
    for (let i=data+8; i+1<bytes.length; i+=2) peak = Math.max(peak,Math.abs(bytes.readInt16LE(i)));
    assert.ok(peak > 100, 'The decoded voice note contains audible samples');
  });
}

test('bundled video fallback produces MP4 from the VP9 WebM sample',async()=>{
  const bytes=fs.readFileSync(path.join(demo,'video/motion-chart.webm'));
  const result=await worker('media-worker',{bytes,ext:'webm',video:true});
  assert.equal(result.mime,'video/mp4');assert.equal(Buffer.from(result.bytes).toString('ascii',4,8),'ftyp');
});
