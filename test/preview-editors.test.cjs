const assert = require('node:assert/strict');
const { test } = require('node:test');
const { minimatch } = require('minimatch');
const { contributes } = require('../package.json');
const { previewFormats } = require('../dist/formats');

test('editor selectors cover exactly the preview formats with no conflicting defaults', () => {
  const suffixes = new Set(previewFormats.filter(format => !format.includes('.')));
  const declared = new Set();
  for (const editor of contributes.customEditors) {
    for (const { filenamePattern } of editor.selector) {
      assert.match(filenamePattern, /^\*\.\{[a-z0-9,]+\}$/);
      for (const suffix of filenamePattern.slice(3, -1).split(',')) {
        assert.ok(!declared.has(suffix), suffix);
        declared.add(suffix);
      }
    }
  }
  assert.deepEqual(declared, suffixes);
  const menuPattern = (menu, command = 'fileBrowserPlus.preview') => {
    const item = contributes.menus[menu].find(item => item.command === command);
    assert.match(item.when, /resourceScheme != untitled/);
    const pattern = [...item.when.matchAll(/resourceExtname =~ \/([^/]+)\/i/g)].at(-1)[1];
    return new RegExp(pattern, 'i');
  };
  const explorer = menuPattern('explorer/context');
  const context = menuPattern('editor/context');
  const contextWith = menuPattern('editor/context', 'fileBrowserPlus.previewWith');
  const title = menuPattern('editor/title');
  const optional = new Set('html htm md markdown mdown json csv tsv ejs hbs handlebars mustache eml rtf drawio gltf obj png jpg jpeg gif webp svg bmp avif ico mp3 wav ogg oga mp4 webm'.split(' '));
  for (const format of [...previewFormats, 'bin', 'txt', 'htmlx']) {
    const file = 'test.' + format;
    const editors = contributes.customEditors.filter(editor => editor.selector.some(selector => minimatch(file, selector.filenamePattern)));
    const supported = previewFormats.includes(format);
    assert.deepEqual(editors.map(editor => editor.priority), supported ? [optional.has(format) ? 'option' : 'default'] : [], format);
    const ext = file.slice(file.lastIndexOf('.')).toUpperCase();
    assert.equal(explorer.test(ext), supported, format);
    assert.equal(context.test(ext), supported, format);
    assert.equal(contextWith.test(ext), supported, format);
    assert.equal(title.test(ext), optional.has(format), format);
  }
});
