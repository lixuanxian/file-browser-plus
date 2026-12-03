import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

for (const [name, grammar] of Object.entries({bash,css,javascript,json,python,sql,typescript,xml,yaml})) {
  hljs.registerLanguage(name,grammar);
}

export function markdownHighlighter(): (code: string, language: string) => string {
  let remaining = 64 * 1024;
  return (code, language) => {
    if (code.length > 8192 || code.length > remaining || !hljs.getLanguage(language)) return '';
    remaining -= code.length;
    return hljs.highlight(code, { language, ignoreIllegals:true }).value;
  };
}
