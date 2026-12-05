const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');
const { gzipSync, gunzipSync } = require('node:zlib');
const { previewKind } = require('../dist/formats');
const { renderMarkdown, renderHtml, localAsset } = require('../dist/markup');
const demo = path.resolve(__dirname, '../demo');
const resolve = parts => 'https://file.example/' + parts.join('/');
function worker(name, data, request) {
  return new Promise((resolve, reject) => {
    const job = new Worker(path.resolve(__dirname, '../dist', name + '.cjs'), { workerData: data });
    job.once('error', reject);
    if (request) job.postMessage(request);
    job.once('message', msg => {
      void job.terminate();
      if (msg.error || msg.fatal) reject(new Error(msg.error || msg.fatal)); else resolve(msg.result);
    });
  });
}
const grid = (data, request = {}) => worker('grid-worker', data,
  { id:1, table:0, size:50, start:0, column:0, query:'', full:false, ...request });
function gridFile(file, request) {
  return grid({ bytes:fs.readFileSync(path.join(demo,file)), kind:previewKind(file), ext:path.extname(file).slice(1), zh:false },request);
}
function document(file, extra={}) {
  return worker('document-worker', { bytes: fs.readFileSync(path.join(demo, file)), kind: previewKind(file),
    ext: path.extname(file).slice(1), zh: false, ...extra });
}

test('new document previews expose the content and structure of the sample files', async () => {
  const cases = {
    'documents/survey.eml': ['Survey Team','crew@example.org','West pier','stations.csv'],
    'documents/survey.msg': ['Harbor survey','crew@example.org','Observe the west pier'],
    'documents/field-notes.rtf': ['<strong>Harbor survey</strong>','<em>High water'],
    'documents/guide.epub': ['href="#chapter-1"','id="chapter-0"','Follow the channel buoy'],
    'documents/route.drawio': ['West pier','<ellipse','<polyline'],
    'documents/route.vsdx': ['<path','West pier','Buoy'],
    'documents/survey.ofd': ['viewBox="0 0 160 90"','<path','West pier'],
    'iwork/survey.numbers': ['<table>','<td>12</td>'],
    'iwork/survey.pages': ['Soundings at the west pier'],
    'iwork/survey.key': ['1. Harbor survey','2. Tide chart','High water']
  };
  for (const [file, values] of Object.entries(cases)) {
    const html = await document(file);
    for (const value of values) assert.ok(html.includes(value), file+' should contain '+value);
  }
  const first = await document('documents/scan.tiff');
  const last = await document('documents/scan.tiff',{page:99});
  assert.match(first,/Page 1 \/ 2/);
  assert.match(last,/Page 2 \/ 2/);
  assert.notEqual(first.match(/base64,([^"]+)/)[1],last.match(/base64,([^"]+)/)[1]);
});

test('template engines infer nested variables, render editable JSON and resolve local partials', async () => {
  const render = (ext, source, extra = {}) => worker('template-worker',{ext,source,...extra});
  const ejs = await render('ejs',fs.readFileSync(path.join(demo,'templates/station.ejs'),'utf8'));
  assert.match(ejs.html,/<li>Sample name<\/li>/);
  assert.equal(JSON.parse(ejs.json).showStations,true);
  for (const [ext, source] of [['hbs','{{#each items}}{{title}}{{/each}}'],['mustache','{{#items}}{{title}}{{/items}}']]) {
    assert.equal((await render(ext,source)).html,'Sample title');
    assert.equal((await render(ext,source,{variables:'{"items":[{"title":"A"},{"title":"B"}]}'})).html,'AB');
    assert.equal((await render(ext,'{{> card}}',{partials:{['card.'+ext]:'{{name}}'}})).html,'Sample name');
  }
  const source = '<%- include("parts/card") %>';
  assert.equal((await render('ejs',source,{partials:{'parts/card.ejs':'<%- include("text") %>','parts/text.ejs':'<%= user.name %>'}})).html,'Sample name');
  assert.match((await render('ejs',source)).error,/Unknown partial/);
  assert.equal((await render('ejs','<%= typeof process %> / <%= typeof require %>',{variables:'{}'})).html,'undefined / undefined');
  const invalid = await render('ejs','<%= title %>',{variables:'{'});
  assert.equal(invalid.json,'{');
  assert.ok(invalid.error);
});

test('HTML mail leaves external images and active content out of the reading pane', async () => {
  const bytes = Buffer.from('Subject: Reading pane\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' +
    '<p>West pier</p><img src="https://example.org/pixel.png"><script>unused()</script>');
  const html = await worker('document-worker',{kind:'email',ext:'eml',bytes});
  assert.match(html,/<p>West pier<\/p>/);
  assert.doesNotMatch(html,/pixel\.png|unused|<script/i);
});

test('file dispatch recognizes current and binary Office formats regardless of case', () => {
  for (const [file, kind] of Object.entries({ 'A.OPUS':'audio','A.SILK':'audio','A.GLB':'model','A.PSB':'photoshop','A.JSON':'json',
    'A.DPS':'presentation','A.XLTM':'workbook','A.ODT':'opendocument','A.sqlite3':'sqlite','A.Parquet':'parquet' })) {
    assert.equal(previewKind(file), kind);
  }
  for (const [ext, kind] of Object.entries({ DOC:'word', XLS:'workbook', PPT:'presentation' })) assert.equal(previewKind('a.'+ext), kind);
  for (const ext of ['sxw','sxc','sxi']) assert.equal(previewKind('a.'+ext), undefined);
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
  const result = await grid({bytes,kind:'workbook',ext:'xlsx',zh:false});
  assert.deepEqual(result.rows[0], ['2027-03-16','28%','=4+7']);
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

for (const file of ['office/survey.docx','office/briefing.pptx','openoffice/field-notes.odt',
  'openoffice/briefing.odp','openoffice/stations.odg',
  'wps/harbor.wps','wps/briefing.dps','office/survey.doc','office/briefing.ppt']) {
  test('packaged document reader displays ' + file, async () => {
    const html = await document(file);
    assert.match(html, /Channel/);
    if (/ppt|odp|dps/.test(file)) {
      assert.equal(html.match(/<section>/g).length, 2);
      assert.ok(html.indexOf('Harbor survey') < html.indexOf('Channel'));
    }
  });
}

for (const file of ['data/stations.csv','data/stations.tsv','data/stations.parquet','data/survey.sqlite',
  'office/soundings.xlsx','office/soundings.xls','office/soundings.xlsb','openoffice/stations.ods','wps/soundings.et']) {
  test('paged reader preserves values in ' + file, async () => {
    const result = await gridFile(file, {query:'Channel', full:true});
    assert.ok(result.rows.flat().includes('Channel'));
    if (file.startsWith('data/')) {
      const plain = await gridFile(file,{table:result.table});
      assert.ok(plain.rows.flat().includes('Pier, east side'));
      assert.ok(plain.rows.flat().includes('Two passes\nverified'));
    } else assert.ok(result.available.length >= 1);
  });
}

test('SQLite keeps exact integers, empty schemas, literal search and quoted identifiers', async () => {
  const SQL = await require('sql.js')();
  const db = new SQL.Database();
  db.run('CREATE TABLE "Numbers "" in name"(n INTEGER); INSERT INTO "Numbers "" in name" VALUES(9007199254740993); CREATE TABLE empty_items(id TEXT); CREATE TABLE strings(s TEXT)');
  db.run('INSERT INTO strings VALUES (?)',['100%_verified']);
  const bytes = db.export(); db.close();
  const data = {bytes,kind:'sqlite',ext:'sqlite',zh:false};
  assert.deepEqual((await grid(data)).rows,[['9007199254740993']]);
  assert.deepEqual((await grid(data,{table:1})).columns,['id']);
  assert.deepEqual((await grid(data,{query:'%_',full:true})).available,[{id:2,name:'strings',count:1}]);
  assert.equal((await grid(data,{query:'%_'})).total,0);
});

test('search and page navigation reach rows and columns beyond the first batch', async () => {
  const columns = Array.from({length:41},(_,i) => 'c'+i);
  const records = Array.from({length:256},(_,i) => [...Array(40).fill('sample'), 'value-'+i].join(','));
  const data = {bytes:Buffer.from([columns.join(','),...records].join('\n')),kind:'delimited',ext:'csv'};
  const last = await grid(data,{start:250,column:40});
  assert.deepEqual(last.rows.at(-1),['value-255']);
  assert.equal(last.total,256);
  assert.deepEqual((await grid(data,{query:'value-255',column:40})).rows,[['value-255']]);
});

test('SQLite, Excel and CSV query the same second and final filtered pages', async () => {
  const records = Array.from({ length: 214 }, (_, i) => [i + 1, i % 2 ? 'selected' : 'other']);
  const SQL = await require('sql.js')();
  const db = new SQL.Database();
  db.run('CREATE TABLE records(id INTEGER PRIMARY KEY, label TEXT) WITHOUT ROWID');
  for (const row of records) db.run('INSERT INTO records VALUES (?, ?)', row);
  const XLSX = require('xlsx');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['id','label'], ...records]), 'Records');
  const datasets = [
    { kind: 'sqlite', ext: 'sqlite', bytes: db.export() },
    { kind: 'workbook', ext: 'xlsx', bytes: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) },
    { kind: 'delimited', ext: 'csv', bytes: Buffer.from(['id,label', ...records.map(row => row.join(','))].join('\n')) }
  ];
  db.close();
  for (const data of datasets) {
    const second = await grid(data, { start: 50, query: 'selected' });
    assert.equal(second.total, 107);
    assert.equal(second.rows.length, 50);
    assert.deepEqual(second.rows[0], ['102','selected']);
    assert.deepEqual(second.rows.at(-1), ['200','selected']);
    const last = await grid(data, { start: 1000, size: 100, query: 'selected' });
    assert.equal(last.start, 100);
    assert.equal(last.rows.length, 7);
    assert.deepEqual(last.rows.at(-1), ['214','selected']);
    assert.equal(last.numbers.at(-1), data.kind === 'workbook' ? 215 : data.kind === 'sqlite' ? 107 : 214);
  }
});

test('file-backed readers open local data without receiving a copy of the file', async () => {
  for (const [kind, ext] of [['sqlite','sqlite'], ['delimited','csv'], ['parquet','parquet']]) {
    const filePath = path.join(demo, 'data', kind === 'sqlite' ? 'survey.sqlite' : 'stations.' + ext);
    const result = await grid({ filePath, maximum: fs.statSync(filePath).size, kind, ext }, { query: 'Channel', full: true });
    assert.ok(result.rows.flat().includes('Channel'), kind);
  }
  const filePath = path.join(demo, 'archives', 'harbor.zip');
  const input = { filePath, maximum: fs.statSync(filePath).size, name: 'backup.bin', format: 'archive' };
  const listing = await worker('archive-worker', input);
  const index = listing.entries.findIndex(entry => entry.path.endsWith('stations.csv'));
  const result = await worker('archive-worker', { ...input, member: { index, path: listing.entries[index].path } });
  assert.deepEqual(Buffer.from(result), fs.readFileSync(path.join(demo, 'data', 'stations.csv')));
});

test('design archives return an embedded PNG from the real Sketch sample', async () => {
  const html = await document('design/depth-chart.sketch');
  assert.match(html,/data:image\/png;base64,iVBOR/);
});

async function archive(name, bytes, zh = false) {
  assert.equal(previewKind(name), 'archive');
  const index = await worker('archive-worker', { name, bytes, zh });
  return require('../dist/archive-index').archiveTable(index,'binary',zh);
}
const archiveSample = ext => fs.readFileSync(path.join(demo, 'archives', 'harbor.' + ext));

test('member extraction returns the selected bytes from every supported container', async () => {
  const expected = fs.readFileSync(path.join(demo, 'data', 'stations.csv'));
  for (const ext of ['zip', '7z', 'rar', 'tar', 'tar.gz', 'tar.bz2', 'tar.xz', 'tar.zst']) {
    const data = { name: 'harbor.' + ext, bytes: ext === 'tar' ? gunzipSync(archiveSample('tar.gz')) : archiveSample(ext) };
    const { entries } = await worker('archive-worker', data);
    const index = entries.findIndex(entry => entry.path === 'data/stations.csv');
    assert.ok(index >= 0, ext);
    const result = await worker('archive-worker', { ...data, member: { index, path: entries[index].path } });
    assert.deepEqual(Buffer.from(result), expected, ext);
  }
});

test('standalone filters return the entire file even when it also looks like an empty TAR', async () => {
  const expected = Buffer.alloc(1024);
  const inputs = {
    gz: gzipSync(expected),
    bz2: Buffer.from('QlpoOTFBWSZTWXT1rfcAAARAAMAAAAggADCAKmlFrDi7kinChIOnrW+4', 'base64'),
    xz: Buffer.from('/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj4AP/AAtdAABv/f//o7d/RjIAAAAMJ2kgl2N4wwABJ4AIAAAALnmurbHEZ/sCAAAAAARZWg==', 'base64'),
    zst: Buffer.from('KLUv/WAAA00AABAAAAEA+yuABQ==', 'base64')
  };
  for (const [ext, bytes] of Object.entries(inputs)) {
    const result = await worker('archive-worker', { name: 'data.bin.' + ext, bytes, member: { index: 0, path: 'data.bin' } });
    assert.deepEqual(Buffer.from(result), expected, ext);
  }
});

test('opening a doubly compressed standalone file preserves the inner compressed member', async () => {
  const inner = gzipSync('Channel');
  const data = { name: 'reading.txt.gz.gz', bytes: gzipSync(inner) };
  const member = { index: 0, path: 'reading.txt.gz' };
  const { entries } = await worker('archive-worker', data);
  assert.equal(entries[0].size, inner.length);
  const result = await worker('archive-worker', { ...data, member });
  assert.deepEqual(Buffer.from(result), inner);
});

test('archive selection checks the index and path and only offers eligible files', async () => {
  const { archiveTable } = require('../dist/archive-index');
  const paths = ['visible.txt', '../outside.txt', '/root.txt', 'C:\\drive.txt', 'secret.txt', 'shortcut', 'large.bin'];
  const entries = paths.map((path, i) => ({
    path, type: i === 5 ? 'link' : 'file', encrypted: i === 4, size: i === 6 ? 200_000_001 : 1
  }));
  const html = archiveTable({ entries, truncated: false }, 'binary', false);
  assert.deepEqual(Array.from(html.matchAll(/data-entry="(\d+)"/g), match => match[1]), ['0', '6']);
  const bytes = Buffer.concat([tarHeader('listed.txt'), tarHeader('linked.txt', '2'), Buffer.alloc(1024)]);
  for (const member of [{ index: 0, path: 'elsewhere.txt' }, { index: 1, path: 'linked.txt' }, { index: 3, path: 'listed.txt' }]) {
    await assert.rejects(worker('archive-worker', { name: 'bundle.tar', bytes, member }), /member is unavailable/);
  }
});

test('the bundled archive reader lists paths and original sizes across containers and TAR filters', async () => {
  for (const [name, bytes] of [
    ...['zip', '7z', 'rar', 'tar.gz', 'tar.bz2', 'tar.xz', 'tar.zst'].map(ext => ['harbor.' + ext, archiveSample(ext)]),
    ['harbor.TAR', gunzipSync(archiveSample('tar.gz'))], ['harbor.TGZ', archiveSample('tar.gz')],
    ['harbor.TBZ', archiveSample('tar.bz2')], ['harbor.tbz2', archiveSample('tar.bz2')],
    ['harbor.TXZ', archiveSample('tar.xz')], ['harbor.tzst', archiveSample('tar.zst')]
  ]) {
    const html = await archive(name, bytes);
    assert.match(html, /2 entries/, name);
    assert.match(html, /data\/stations\.csv<\/bdi><\/button><\/td><td>File<\/td><td>112 B/, name);
    assert.match(html, /data\/survey\.json<\/bdi><\/button><\/td><td>File<\/td><td>248 B/, name);
  }
});

test('standalone compressed files show their filename and expanded size', async () => {
  for (const [suffix, bytes] of [
    ['gz', gzipSync('Channel')],
    ['bz2', Buffer.from('QlpoOTFBWSZTWTwJECAAAAAFAAgAIkUgACIYaDALSDMLuSKcKEgeBIgQAA==', 'base64')],
    ['xz', Buffer.from('/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAGQ2hhbm5lbAAAMlTxSYdY0ugAAR8HFi64cx+2830BAAAAAARZWg==', 'base64')],
    ['zst', Buffer.from('KLUv/SAHOQAAQ2hhbm5lbA==', 'base64')]
  ]) {
    const html = await archive('readings.txt.' + suffix, bytes, true);
    assert.match(html, /共 1 个条目/);
    assert.match(html, /readings\.txt<\/bdi><\/button><\/td><td>文件<\/td><td>7 B/);
  }
  assert.match(await archive('empty.gz', gzipSync('')), />0 B</);
  assert.match(await archive('words.txt.gz', gzipSync('one\ntwo\n')), /words\.txt.*>8 B</);
  assert.match(await archive('zeros.bin.gz', gzipSync(Buffer.alloc(1024))), /zeros\.bin.*>1 KiB</);
});

test('empty archives and unreadable headers have distinct messages', async () => {
  const emptyZip = Buffer.concat([Buffer.from('504b0506', 'hex'), Buffer.alloc(18)]);
  assert.match(await archive('empty.zip', emptyZip), /This archive is empty/);
  assert.match(await archive('empty.tar', Buffer.alloc(1024), true), /压缩包为空/);
  for (const name of ['bad.zip', 'bad.gz', 'bad.tar.gz', 'bad.rar', 'bad.7z']) {
    await assert.rejects(archive(name, Buffer.from('ordinary text')), /Cannot read the archive/);
  }
  await assert.rejects(archive('truncated.rar', archiveSample('rar').subarray(0, 30), true), /无法读取压缩包目录/);
  await assert.rejects(archive('invalid.tgz', gzipSync('single file')), /Cannot read the archive/);
});

function tarHeader(path, type = '0', size = 0) {
  const header = Buffer.alloc(512);
  header.write(path);
  header.write(size.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar', 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0', 148);
  return header;
}

test('archive paths stay inert and folders and links retain their types', async () => {
  const tar = Buffer.concat([tarHeader('资料/', '5'), tarHeader('资料/<b>&.txt'), tarHeader('link', '2'), Buffer.alloc(1024)]);
  const html = await archive('paths.tar', tar);
  assert.match(html, /资料\/<\/bdi><\/td><td>Folder/);
  assert.match(html, /资料\/&lt;b&gt;&amp;\.txt/);
  assert.match(html, />Link</);
  assert.doesNotMatch(html, /<b>|href=/);
});

test('archive preview reports listing and compressed TAR expansion limits', async () => {
  const headers = Array.from({ length: 1000 }, (_, i) => tarHeader('entry-' + i));
  const end = Buffer.alloc(1024);
  const full = await archive('all.tar', Buffer.concat([...headers, end]));
  assert.match(full, />1000 entries</);
  const partial = await archive('more.tar', Buffer.concat([...headers, tarHeader('extra-entry'), end]));
  assert.match(partial, /Showing the first 1000 entries/);
  assert.doesNotMatch(partial, /extra-entry/);
  const largeEntry = tarHeader('large.bin', '0', 200_000_001);
  await assert.rejects(archive('large.tgz', gzipSync(Buffer.concat([largeEntry, end]))), /Expanded data exceeds the preview limit/);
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
    const data = {bytes:Buffer.from('invalid input'),kind,ext:'db',zh:false};
    await assert.rejects(['sqlite','parquet'].includes(kind) ? grid(data) : worker('document-worker',data), Error);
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
