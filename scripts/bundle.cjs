const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');

async function notices(inputs) {
  const packages = new Set();
  for (const file of Object.keys(inputs)) {
    const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//g;
    for (const part of file.matchAll(match)) packages.add(file.slice(0, part.index + part[0].length - 1));
  }
  const blocks = [];
  for (const directory of [...packages].sort()) {
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    blocks.push(manifest.name + ' ' + manifest.version + ' — ' + JSON.stringify(manifest.license || manifest.licenses));
    for (const file of await fs.readdir(directory)) {
      if (/^(licen[cs]e|copying|notice|third-party-(?:licenses|notices))([.-].*)?$/i.test(file)) {
        const full = path.join(directory, file);
        if ((await fs.stat(full)).isFile()) blocks.push(await fs.readFile(full, 'utf8'));
      }
    }
    if (manifest.name === 'cupertino-files') {
      blocks.push(await fs.readFile(path.join(directory, 'LICENSES', 'BSD-3-Clause-lzfse.txt'), 'utf8'));
    }
  }
  await fs.writeFile('dist/THIRD-PARTY.txt', blocks.join('\n\n'));
}

async function build() {
  if (process.argv.includes('--watch')) console.log('Building File Browser Plus bundles.');
  const pdf = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const target = path.join('dist', 'pdfjs');
  const draco = path.dirname(require.resolve('three/addons/libs/draco/gltf/draco_decoder.wasm'));
  const decoderTarget = path.join('dist','visuals','draco');
  await fs.mkdir(decoderTarget, { recursive: true });
  for (const name of ['draco_decoder.wasm','draco_wasm_wrapper.js']) await fs.copyFile(path.join(draco,name),path.join(decoderTarget,name));
  await fs.mkdir(target, { recursive: true });
  const shared = { bundle: true, legalComments: 'eof', metafile: true, logLevel: 'warning' };
  const backend = { ...shared, platform: 'node', format: 'cjs', target: 'node20' };
  const plans = [
    { ...backend, entryPoints: ['src/extension.ts'], outfile: 'dist/file-browser-plus.cjs', external: ['vscode'] },
    { ...backend, entryPoints: ['src/document-worker.mjs'], outfile: 'dist/document-worker.cjs' },
    { ...backend, entryPoints: ['src/template-worker.mjs'], outfile: 'dist/template-worker.cjs' },
    { ...backend, entryPoints: ['src/archive-worker.mjs'], outfile: 'dist/archive-worker.cjs',
      // Emscripten locates its adjacent WASM module using the worker's URL.
      define: { 'import.meta.url': 'archiveWorkerUrl' },
      banner: { js: "const archiveWorkerUrl = require('node:url').pathToFileURL(__filename).href;" } },
    { ...backend, entryPoints: ['src/grid-worker.mjs'], outfile: 'dist/grid-worker.cjs' },
    { ...backend, entryPoints: ['src/media-worker.cjs'], outfile: 'dist/media-worker.cjs' },
    { ...shared, entryPoints: ['src/web/model.js','src/web/photoshop.js'], platform: 'browser', format: 'esm', target: 'chrome128', outdir: 'dist/visuals' }
  ];
  const results = await Promise.all(plans.map(plan => esbuild.build(plan)));
  const engineInputs = {};
  await fs.mkdir('dist/templates', { recursive: true });
  for (const [name, file] of Object.entries({ejs:'ejs.min.js',handlebars:'dist/handlebars.min.js',mustache:'mustache.min.js'})) {
    const source = path.join(path.dirname(require.resolve(name + '/package.json')), file);
    await fs.copyFile(source, 'dist/templates/' + name + '.js');
    engineInputs[path.relative('.',source).split(path.sep).join('/')] = {};
  }
  await notices(Object.assign(engineInputs, ...results.map(r => r.metafile.inputs)));
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    await fs.copyFile(path.join(pdf, 'legacy', 'build', name), path.join(target, name));
  }
  for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
    await fs.cp(path.join(pdf, name), path.join(target, name), { recursive: true });
  }
  await Promise.all([
    fs.copyFile(require.resolve('streamarchive/lib/wasm/streamarchive.wasm'), 'dist/streamarchive.wasm'),
    fs.copyFile(require.resolve('@ffmpeg/core/wasm'), 'dist/ffmpeg-core.wasm'),
    fs.copyFile(require.resolve('sql.js/dist/sql-wasm.wasm'), 'dist/sql-wasm.wasm'),
    fs.copyFile(path.join(path.dirname(require.resolve('silk-wasm')),'silk.wasm'), 'dist/silk.wasm')
  ]);
  if (process.argv.includes('--watch')) {
    const contexts = await Promise.all(plans.map(plan => esbuild.context(plan)));
    await Promise.all(contexts.map(context => context.watch()));
    console.log('Watching File Browser Plus bundles.');
    await new Promise(() => {});
  }
}

build().catch(error => { console.error(error); process.exitCode = 1; });
