import { escapeHtml as e } from './html';
import { t } from './text';

export const label = (en: string, zh: string) => e(t(en, zh));
export function fileHeading(name: string, format: string): string {
  return '<header class="file-heading"><span class="format">' + e(format.toUpperCase()) + '</span><h1>' + e(name) + '</h1></header>';
}
export function gridView(sqlite: boolean): string {
  const search = label('Search all rows', '搜索所有行');
  const sheet = label(sqlite ? 'Table' : 'Sheet or dataset', sqlite ? '数据表' : '工作表或数据集');
  const page = label('Page', '页码');
  return `<div class="grid-tools"><label class="dataset">${sheet}<select id="dataset"></select></label>
    <input type="search" id="search" maxlength="2048" aria-label="${search}" placeholder="${search}">
    ${sqlite ? '<label class="check"><input id="full" type="checkbox">' + label('Full database search','整库全文搜索') + '</label>' : ''}</div>
    <div id="grid-scroll" tabindex="0" aria-label="${label('Data rows','数据行')}"><table><thead></thead><tbody></tbody></table><p id="empty" hidden></p></div>
    <footer class="pager"><span id="range" role="status"></span><span class="spacer"></span>
    <span id="column-tools" hidden><button id="col-prev" aria-label="${label('Previous columns','上一组列')}">‹</button><span id="col-range"></span><button id="col-next" aria-label="${label('Next columns','下一组列')}">›</button></span>
    <label>${label('Rows','每页行数')} <select id="size"><option value="auto">${label('Auto','自动')}</option><option>50</option><option>100</option></select></label>
    <button id="prev" aria-label="${label('Previous page','上一页')}">‹</button><label>${page} <input id="page" type="number" min="1" value="1"></label><span id="pages"></span>
    <button id="next" aria-label="${label('Next page','下一页')}">›</button></footer>`;
}
export function pdfView(): string {
  return `<nav class="reader-tools" aria-label="PDF"><button id="previous" aria-label="${label('Previous page','上一页')}">‹</button>
    <label>${label('Page','页码')} <input type="number" id="page" value="1" min="1"></label><span id="pages"></span>
    <button id="next" aria-label="${label('Next page','下一页')}">›</button><select id="zoom" aria-label="${label('Zoom','缩放')}">
    <option value="width">${label('Fit width','适应宽度')}</option><option value="page">${label('Fit page','适应整页')}</option>
    ${[50,75,100,125,150,200].map(n => '<option value="' + n + '">' + n + '%</option>').join('')}</select>
    <span role="status">${label('Loading…','正在加载…')}</span></nav><div class="pdf-scroll" tabindex="0" aria-label="${label('Document pages','文档页面')}"></div>`;
}
