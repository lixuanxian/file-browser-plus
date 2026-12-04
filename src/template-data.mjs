import { parse } from 'acorn';
import { fullAncestor } from 'acorn-walk';
import Handlebars from 'handlebars/dist/cjs/handlebars/compiler/base';
import Mustache from 'mustache';

const item = Symbol('array item');
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const globals = new Set([
  'locals',
  'undefined',
  'NaN',
  'Infinity',
  'JSON',
  'Math',
  'Date',
  'String',
  'Number',
  'Array',
  'Object',
  'Boolean',
  'RegExp',
  'Intl',
  'Error',
  'Set',
  'Map',
  'Symbol',
  'parseInt',
  'parseFloat',
  'isNaN',
  'encodeURIComponent',
  'decodeURIComponent',
  'console',
  'include',
  'globalThis'
]);
function samples(zh) {
  const data = Object.create(null);
  function set(path, value) {
    if (
      !path?.length ||
      path.length > 32 ||
      path.some((k) => k !== item && (typeof k !== 'string' || !k || forbidden.has(k)))
    )
      return;
    let obj = data;
    for (let i = 0; i < path.length; i++) {
      const key = path[i] === item ? 0 : path[i];
      if (i === path.length - 1) {
        if (!Object.hasOwn(obj, key) || (value !== undefined && typeof obj[key] !== 'object')) {
          obj[key] = value ?? (zh ? '示例 ' : 'Sample ') + (key === 0 ? (zh ? '项目' : 'item') : key);
        }
      } else {
        const array = path[i + 1] === item;
        if (!Object.hasOwn(obj, key) || typeof obj[key] !== 'object' || Array.isArray(obj[key]) !== array)
          obj[key] = array ? [] : Object.create(null);
        obj = obj[key];
      }
    }
  }
  return { data, set };
}

function ejsSamples(source, set) {
  const chunks = [];
  for (const match of source.matchAll(/<%([=#_%\-]?)([\s\S]*?)[_\-]?%>/g)) {
    const [, flag, code] = match;
    if (flag === '%' || flag === '#') continue;
    chunks.push(flag === '=' || flag === '-' ? '\n(' + code + '\n);\n' : '\n' + code + '\n');
  }
  const tree = parse(chunks.join(''), { ecmaVersion: 'latest', allowReturnOutsideFunction: true });
  const scopes = [];
  const bind = (id, scope, expr, asItem = false) => {
    if (id?.type === 'Identifier') scopes.push({ name: id.name, start: scope.start, end: scope.end, expr, asItem });
  };
  fullAncestor(tree, (n, _, anc) => {
    const parent = anc.at(-2);
    if (n.type === 'VariableDeclarator')
      bind(
        n.id,
        [...anc].reverse().find((a) => a.type === 'BlockStatement' || a.type === 'Program'),
        n.init
      );
    if (n.type === 'ForOfStatement') bind(n.left.declarations?.[0]?.id ?? n.left, n.body, n.right, true);
    if (['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(n.type)) {
      if (n.id) bind(n.id, tree);
      for (const [i, param] of n.params.entries()) {
        const iter =
          i === 0 &&
          parent?.type === 'CallExpression' &&
          ['map', 'forEach', 'filter', 'some', 'every', 'find'].includes(parent.callee.property?.name);
        bind(param, n.body, iter ? parent.callee.object : undefined, iter);
      }
    }
  });
  // Prefer the closest lexical binding, including the item of an enclosing loop.
  scopes.sort((a, b) => a.end - a.start - (b.end - b.start));
  const resolve = (n, seen = new Set()) => {
    if (!n || seen.has(n) || seen.size >= 32) return;
    seen.add(n);
    if (n.type === 'ChainExpression') return resolve(n.expression, seen);
    if (n.type === 'Identifier') {
      if (n.name === 'locals') return [];
      const binding = scopes.find((s) => s.name === n.name && s.start <= n.start && s.end >= n.end);
      if (binding) {
        const path = resolve(binding.expr, seen);
        return path && (binding.asItem ? [...path, item] : path);
      }
      if (!globals.has(n.name)) return [n.name];
    }
    if (n.type === 'MemberExpression') {
      const base = resolve(n.object, seen);
      const key = n.computed
        ? n.property.type === 'Literal' && typeof n.property.value === 'string'
          ? n.property.value
          : item
        : n.property.name;
      if (base && key !== undefined) return [...base, key];
    }
  };
  fullAncestor(tree, (n, _, anc) => {
    const parent = anc.at(-2);
    if (n.type === 'ForOfStatement') {
      const path = resolve(n.right);
      if (path) set([...path, item]);
      return;
    }
    if (n.type !== 'Identifier' && n.type !== 'MemberExpression') return;
    if (parent?.type === 'MemberExpression' && parent.object === n) return;
    if ((parent?.type === 'VariableDeclarator' && parent.id === n) || parent?.params?.includes(n)) return;
    const path = resolve(n);
    if (!path?.length) return;
    if (n.type === 'MemberExpression' && parent?.type === 'CallExpression' && parent.callee === n) {
      const method = path.pop();
      if (['forEach', 'map', 'filter', 'some', 'every', 'find', 'join'].includes(method)) set([...path, item]);
      else set(path, method === 'toFixed' ? 1 : undefined);
    } else if (path.at(-1) === 'length') {
      path.pop();
      set([...path, item]);
    } else if (parent?.test === n || parent?.operator === '!') set(path, true);
    else if (
      parent?.type === 'BinaryExpression' &&
      (typeof parent.right.value === 'number' || typeof parent.left.value === 'number')
    )
      set(path, 1);
    else set(path);
  });
}

function bracesSamples(source, ext, set) {
  function pathFor(raw, contexts) {
    if (!raw || (raw.startsWith('@') && !raw.startsWith('@root'))) return;
    let scope = contexts.length - 1;
    while (raw.startsWith('../')) {
      scope = Math.max(0, scope - 1);
      raw = raw.slice(3);
    }
    if (raw.startsWith('@root')) {
      scope = 0;
      raw = raw.slice(5);
    }
    const names = raw
      .replace(/^this(?:[./]|$)/, '')
      .split(/[./]/)
      .filter(Boolean);
    return [...contexts[scope], ...names];
  }
  if (ext === 'mustache') {
    function visit(tokens, contexts) {
      for (const [type, name, , , body] of tokens) {
        const path = pathFor(name, contexts);
        if (!path) continue;
        if (type === '#') {
          set([...path, item]);
          visit(body, [...contexts, [...path, item]]);
        } else if (type === '^') {
          set(path, false);
          visit(body, contexts);
        } else if (type === 'name' || type === '&') set(path);
      }
    }
    visit(Mustache.parse(source), [[]]);
    return;
  }
  function visit(program, contexts) {
    for (const node of program?.body || []) {
      const name = node.path?.original;
      if (!name) continue;
      const args = node.params || [];
      const paths = args.filter((p) => p.type === 'PathExpression').map((p) => pathFor(p.original, contexts));
      if (node.type === 'BlockStatement') {
        let child = contexts;
        const path = paths[0] || pathFor(name, contexts);
        if (path) {
          if (name === 'if' || name === 'unless') set(path, name === 'if');
          else if (name === 'with') {
            set(path, {});
            child = [...contexts, path];
          } else {
            set([...path, item]);
            child = [...contexts, [...path, item]];
          }
        }
        visit(node.program, child);
        visit(node.inverse, contexts);
      } else if (node.type === 'MustacheStatement') {
        if (args.length) paths.forEach((p) => set(p));
        else set(pathFor(name, contexts));
      }
    }
  }
  visit(Handlebars.parse(source), [[]]);
}
export function templateData(source, ext, zh, partials = {}) {
  const { data, set } = samples(zh);
  for (const text of [source, ...Object.values(partials)]) {
    if (ext === 'ejs') ejsSamples(text, set);
    else bracesSamples(text, ext, set);
  }
  return data;
}
