import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import { templateData } from './template-data.mjs';

async function render({ source, ext, variables, zh, partials = {} }) {
  let json = variables;
  try {
    if (json === undefined) json = JSON.stringify(templateData(source, ext, zh, partials), null, 2);
    if (json.length > 128 * 1024) throw Error(zh ? '变量超过 128 KiB 上限。' : 'Variables exceed the 128 KiB limit.');
    const data = JSON.parse(json);
    if (!data || Array.isArray(data) || typeof data !== 'object')
      throw Error(zh ? '请输入 JSON 对象。' : 'Enter a JSON object.');
    const engine = ext === 'ejs' ? 'ejs' : ext === 'mustache' ? 'mustache' : 'handlebars';
    const library = readFileSync(join(__dirname, 'templates', engine + '.js'), 'utf8');
    const vm = await newQuickJSWASMModuleFromVariant(variant.default ?? variant);
    // Only JSON strings cross the WASM boundary. There is no host function or module loader.
    const run =
      engine === 'ejs'
        ? `(function render(text,context,dir,depth) {
      if(depth>24)throw Error("Too many nested includes.");
      return ejs.compile(text,{client:true,compileDebug:false})(context,undefined,(ref,extra)=>{
        const parts=dir.slice();
        for(const component of ref.split('/')) {
          if(component==='..') {if(!parts.length)throw Error("Unknown partial: "+ref);parts.pop();}
          else if(component && component!=='.')parts.push(component);
        }
        let name=parts.join('/'); if(!name.endsWith('.ejs'))name+='.ejs';
        if(!Object.hasOwn(partials,name))throw Error("Unknown partial: "+ref);
        return render(partials[name],{...context,...extra},parts.slice(0,-1),depth+1);
      })
    })(source,data,[],0)`
        : engine === 'mustache'
          ? 'Mustache.render(source,data,named)'
          : '(Handlebars.registerPartial(named),Handlebars.compile(source)(data))';
    const code =
      'var window=globalThis,self=globalThis;\n' +
      library +
      '\n;(()=>{const source=' +
      JSON.stringify(source) +
      ',data=JSON.parse(' +
      JSON.stringify(json) +
      '),partials=JSON.parse(' +
      JSON.stringify(JSON.stringify(partials)) +
      '),named=Object.create(null);for(const [key,value] of Object.entries(partials))named[key.slice(0,key.lastIndexOf("."))]=value;const html=' +
      run +
      ';if(html.length>1048576)throw Error("Template output exceeds 1 MiB.");return html})()';
    const html = vm.evalCode(code, {
      memoryLimitBytes: 32 * 1024 * 1024,
      maxStackSizeBytes: 512 * 1024,
      shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 1500)
    });
    return { json, html };
  } catch (error) {
    let message = String(error.message || error);
    if (zh)
      message = message
        .replace('Unknown partial:', '未找到子模板：')
        .replace('Too many nested includes.', '子模板嵌套层级过多。')
        .replace('Template output exceeds 1 MiB.', '模板输出超过 1 MiB。')
        .replace(/^interrupted$/, '模板执行超时。');
    return { json: json ?? '{}', error: message };
  }
}
render(workerData).then(
  (result) => parentPort.postMessage({ result }),
  (error) => parentPort.postMessage({ error: String(error) })
);
