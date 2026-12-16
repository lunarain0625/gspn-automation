/**
 * 门户首页按状态分组的单列表（/requests/lists?type=…），每页 10 条。
 * 翻页要带上分组：?type=X&offset=N（只给 offset 会跳回默认的 New at Store）。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

/** 门户首页的分组（2026-12-17 看到的） */
export const LIST_TYPES = {
    newatstore: 'New at Store',
    newatrepairer: 'Sent to Repairer',
    atrepairer: 'At Repairer',
    atstore: 'At Store',
    quoted: 'Quoted',
};

const MAX_PAGES = 60;

async function readPage(page, type) {
    return page.evaluate((type) => {
        const text = (el) => (el?.innerText ?? '').replace(/ /g, ' ').trim();
        const table = document.querySelector('table.sortable');
        const head = table ? [...table.querySelectorAll('thead th')].map(text) : [];
        const rows = table ? [...table.querySelectorAll('tbody tr')].map(tr => {
            const cells = [...tr.children].map(text);
            const row = Object.fromEntries(head.map((h, i) => [h || `col${i}`, cells[i] ?? '']));
            return row;
        }) : [];
        // "Page 2 of 13." 在一个没有子元素的节点里
        const counter = [...document.querySelectorAll('body *')].filter(e => !e.children.length).map(text).find(t => /^Page \d+ of \d+/.test(t)) ?? '';
        const m = /^Page (\d+) of (\d+)/.exec(counter);
        const activeTab = document.querySelector(`a.${type}.active`) !== null;
        return {head, rows, page: m ? Number(m[1]) : 1, pages: m ? Number(m[2]) : 1, hasTable: Boolean(table), activeTab};
    }, type);
}

export async function listSolvupCases(page, client, type) {
    if (!LIST_TYPES[type]) throw new SolvupError(`Unknown list type "${type}" (use one of: ${Object.keys(LIST_TYPES).join(', ')})`, 'BAD_INPUT');

    step(`Open ${LIST_TYPES[type]}`);
    await client.open(page, `${SOLVUP_BASE}/requests/lists?type=${encodeURIComponent(type)}`);
    const current = await readPage(page, type);
    if (!current.hasTable) throw new SolvupError(`Solvup: no case table on the "${LIST_TYPES[type]}" list`, 'UNEXPECTED_PAGE');
    if (!current.activeTab) throw new SolvupError(`Solvup: opened the "${LIST_TYPES[type]}" list but another tab is selected`, 'UNEXPECTED_PAGE');

    const all = [...current.rows];
    for (let n = 2; n <= Math.min(current.pages, MAX_PAGES); n++) {
        step(`${LIST_TYPES[type]} page ${n}/${current.pages}`);
        await client.open(page, `${SOLVUP_BASE}/requests/lists?type=${encodeURIComponent(type)}&offset=${n}`);
        const next = await readPage(page, type);
        if (!next.activeTab) throw new SolvupError(`Solvup: page ${n} of "${LIST_TYPES[type]}" came back on another tab`, 'UNEXPECTED_PAGE');
        if (next.page !== n) throw new SolvupError(`Solvup: asked for page ${n} of "${LIST_TYPES[type]}" but got page ${next.page}`, 'UNEXPECTED_PAGE');
        all.push(...next.rows);
    }

    return {
        type,
        label: LIST_TYPES[type],
        pages: current.pages,
        // Id 格子有时是 "12730827\nWebform"（门店用网页表单建的单）：取开头的数字，另记标记
        cases: all.map(r => ({
            id: (/^\s*(\d+)/.exec(String(r.Id ?? '')) ?? [])[1] ?? '',
            webform: /webform/i.test(String(r.Id ?? '')),
            customer: r.Customer ?? null,
            product: r.Product ?? null,
            brand: r.Brand ?? null,
            store: r.Store ?? null,
            age: r.Age ?? null,
            status: r.Status ?? null,
        })).filter(r => /^\d+$/.test(r.id)),
        fetchedAt: new Date().toISOString(),
    };
}
