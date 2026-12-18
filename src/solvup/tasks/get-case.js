/**
 * 读一张 Solvup 单的门户详情页（/requests/view/<id>）。
 * 比 API 多的：notes 带提交人 / 当时状态 / 可见范围 / 时间 / 附件；还有这张单当前能做哪些状态操作。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';
import {statusCodeFromText} from '../utils/status-codes.js';

/** 门户时间 `15-12-2026 17:27:55` / `01-12-2026 16:06 PM`（墨尔本本地时间）→ `2026-12-15 17:27:55`，时区换算留给 main-app */
export function normalisePortalTime(value) {
    const m = /^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value ?? '').trim());
    if (!m) return null;
    return `${m[3]}-${m[2]}-${m[1]} ${m[4].padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`;
}

export async function getSolvupCase(page, client, caseId) {
    const id = String(caseId).trim();
    if (!/^\d{6,10}$/.test(id)) throw new SolvupError(`Invalid Solvup case id: ${caseId}`, 'BAD_INPUT');

    step('Open case');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    return readSolvupCasePage(page, id);
}

/** 当前页就是这张单的详情页时直接读（比如加完 note 门户跳回详情页），省一次开页面（门户开一张单 8–11 秒） */
export async function readSolvupCasePage(page, id) {
    step('Read case');
    const raw = await page.evaluate(() => {
        const text = (el) => (el?.innerText ?? '').replace(/ /g, ' ').trim();
        const heading = [...document.querySelectorAll('h1,h2,h3,h4')].map(text).find(t => /^Case status:/i.test(t)) ?? null;
        const panels = {};
        let notes = [];
        for (const panel of document.querySelectorAll('.panel')) {
            const title = text(panel.querySelector('.panel-heading'));
            if (!title) continue;
            const tables = [...panel.querySelectorAll('table')].filter(t => !t.parentElement.closest('table'));
            const readTable = (table) => {
                const out = {};
                const links = [];
                for (const tr of table.querySelectorAll(':scope > tbody > tr, :scope > tr')) {
                    const cells = [...tr.children].filter(c => c.tagName === 'TD' || c.tagName === 'TH');
                    if (cells.length < 2) continue;
                    const label = text(cells[0]).replace(/:\s*$/, '');
                    if (!label) continue;
                    out[label] = text(cells[1]);
                    for (const a of cells[1].querySelectorAll('a[href]')) {
                        links.push({label, name: text(a), url: a.href});
                    }
                }
                return {fields: out, links};
            };
            if (/^Request Notes/i.test(title)) {
                notes = tables.map(readTable).filter(t => Object.keys(t.fields).length);
            } else if (tables.length) {
                panels[title] = Object.assign({}, ...tables.map(t => readTable(t).fields));
            }
        }
        const vendorRa = (document.querySelector('form[action*="/requests/update_ra/"] [name="data[Request][vendor_ra]"]') ?? document.querySelector('[name="data[Request][vendor_ra]"]'))?.value ?? null;
        const serial = document.querySelector('[name="data[Request][serial_number]"]')?.value ?? null;
        // 这张单现在能提交哪些状态（门户按当前状态只放出能做的表单）
        const actions = [...document.querySelectorAll('form[action*="/requests/change_status/"]')].map(f => {
            const status = f.querySelector('[name="data[Request][status]"]');
            const radios = [...f.querySelectorAll('input[type=radio][name="data[Request][status]"]')].map(r => Number(r.value));
            const submit = f.querySelector('[type=submit], button');
            return {
                form: f.id || null,
                targetStatus: radios.length ? radios : status ? [Number(status.value)] : [],
                button: text(submit) || submit?.value || null,
            };
        }).filter(a => a.targetStatus.length);
        // 寄回门店用哪种方式（只在 34 Ready for dispatch 时页面上有快递下拉）：门户按零售商只放出能用的选项
        const courierSelect = document.querySelector('#courier-selector select') ?? document.querySelector('#form_replace [name="data[Request][courier_id]"]');
        const couriers = courierSelect ? [...courierSelect.options].filter(o => o.value).map(o => ({value: o.value, text: o.textContent.trim()})) : null;
        // 快递面板 "Courier service tracking (Store to Repairer / Repairer to Store)"：Solvup 约的快递（Auspost），带面单 / manifest
        const shipments = [...document.querySelectorAll('.panel')].map(p => {
            const heading = (p.querySelector('.panel-heading')?.innerText ?? '').trim();
            const m = heading.match(/Courier service tracking \((.+?)\)/i);
            if (!m) return null;
            const body = (p.querySelector('.panel-body') ?? p).innerText;
            const field = (label) => body.match(new RegExp(`${label}\\s*:\\s*(.+)`, 'i'))?.[1].trim() ?? null;
            const href = (re) => [...p.querySelectorAll('a')].map(a => a.getAttribute('href') || '').find(h => re.test(h)) ?? null;
            const label = href(/render_courier_label\/\d+/);
            const manifest = href(/render_courier_manifest\/\d+/);
            return {
                direction: /repairer to store/i.test(m[1]) ? 'toStore' : /store to repairer/i.test(m[1]) ? 'toRepairer' : m[1],
                bookingDate: field('Booking date'), courier: field('Courier'), cost: field('Cost'),
                trackingNumber: field('Tracking number'), consignmentId: field('Consignment Id'), pickupId: field('Adhoc Pickup Id'),
                courierStatus: field('Auspost Status') ?? field('Status'),
                shipmentId: Number((label ?? manifest ?? '').match(/(\d+)$/)?.[1]) || null,
                hasLabel: !!label, hasManifest: !!manifest,
            };
        }).filter(Boolean);
        return {heading, panels, notes, vendorRa, serial, actions, couriers, shipments, title: document.title};
    });

    if (!raw.heading) {
        throw new SolvupError(`Solvup: case ${id} has no "Case status" on its page — not found or not ours (page: ${raw.title})`, 'NOT_FOUND');
    }

    const statusText = raw.heading.replace(/^Case status:\s*/i, '').trim();
    return {
        id,
        statusText,
        statusCode: statusCodeFromText(statusText),
        vendorRa: raw.vendorRa || null,
        serialNumber: raw.serial || null,
        panels: raw.panels,
        actions: raw.actions,
        dispatch: dispatchMode(raw.couriers),
        shipments: raw.shipments,
        notes: raw.notes.map(({fields, links}) => ({
            submittedBy: fields['Submitted By'] ?? null,
            status: fields['Status'] ?? null,
            visibleTo: fields['Visible to'] ? fields['Visible to'].split(',').map(s => s.trim()).filter(Boolean) : [],
            updated: normalisePortalTime(fields['Updated']),
            updatedRaw: fields['Updated'] ?? null,
            notes: fields['Notes'] ?? '',
            attachments: links.filter(l => l.label === 'Attachment').map(l => ({name: l.name, url: l.url})),
            // 其他带链接的栏（寄回门店那条 note 的 Consignment 运单号 → 快递查询页）
            links: links.filter(l => l.label !== 'Attachment').map(l => ({label: l.label, name: l.name, url: l.url})),
            // 提交报价表单那一条 note 带金额行（Labour: $88.00 / Quote: $88.00 …），页面上只在 note 里有
            quote: noteQuote(fields),
            extra: Object.fromEntries(Object.entries(fields).filter(([k]) => !NOTE_FIELDS.has(k))),
        })),
        fetchedAt: new Date().toISOString(),
    };
}

const NOTE_FIELDS = new Set(['Submitted By', 'Status', 'Visible to', 'Updated', 'Notes', 'Attachment']);

/** "$1,234.50" → 1234.5；不是金额 → null */
function money(v) {
    if (v == null || !/\d/.test(v)) return null;
    const n = Number(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : null;
}

/** note 里的报价金额行；没有报价行 → null */
export function noteQuote(fields) {
    const pick = (re) => {
        const k = Object.keys(fields).find(key => re.test(key.trim()));
        return k ? money(fields[k]) : null;
    };
    const q = {
        parts: pick(/^parts?$/i),
        labour: pick(/^labou?r$/i),
        freight: pick(/^(freight|shipping|postage)$/i),
        total: pick(/^(quote|total|quote total)$/i),
    };
    return Object.values(q).some(v => v != null) ? q : null;
}

/**
 * 寄回门店的方式：auto = 只有 "Automated Courier Booking"（Solvup 用门店的 Auspost 账号约 StarTrack，不填运单号）；
 * manual = 只有快递列表（我们出面单再填运单号）；both = 两种都有；null = 页面上没有快递下拉（不在 34）。
 * 实测：JB Hi-Fi 的单是 manual，The Good Guys 的单是 auto（2026-12-17）。
 */
export function dispatchMode(couriers) {
    if (!couriers) return null;
    const isAuto = (c) => /automated courier booking/i.test(c.text);
    const auto = couriers.some(isAuto);
    const manual = couriers.filter(c => !isAuto(c));
    return {mode: auto && manual.length ? 'both' : auto ? 'auto' : manual.length ? 'manual' : null, couriers: manual};
}
