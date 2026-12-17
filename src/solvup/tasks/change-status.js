/**
 * Solvup 门户上推状态。每个函数对应 main-app outbox 里的一个 Solvup 事件（API 的 SubmitEvent）：
 *
 *   markReceived       3 Sent to repairer        → 4 Received by repairer     （"Item Received" 按钮）        REPAIR_RECEIVED
 *   acceptResolution   4 Received by repairer    → 8 Resolution accepted      （单选 "Vendor"）               ACCEPT_RESOLUTION
 *   createQuote        4 / 6                     → 5 Repair quoted            （单选 "Consumer" + 报价）       CREATE_QUOTE
 *   rectify            8 Resolution accepted     → 34 Ready for dispatch      （outcome 下拉 + 故障勾选）      MARK_SOLVUP_REPAIRED / UNREPAIRED
 *   sendToStore        34 Ready for dispatch     → 9 Sending to store         （快递公司 + 运单号）            MARK_SOLVUP_SENT
 *
 * 流程都一样：打开详情页 → 已经是目标状态就返回 already（不重复提交）→ 不在允许的起点就报错 →
 * 填表提交 → 重新打开核对状态，没变就报错（带门户的提示原话）。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError, submitAndWait} from '../solvup-client.js';
import {statusCodeFromText, SOLVUP_STATUS_TEXT} from '../utils/status-codes.js';

async function readStatus(page) {
    const heading = await page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4')].map(e => e.innerText.trim()).find(t => /^Case status:/i.test(t)) ?? null);
    if (!heading) return {code: null, text: null};
    const text = heading.replace(/^Case status:\s*/i, '').trim();
    return {code: statusCodeFromText(text), text};
}

async function flashText(page) {
    return (await page.locator('.alert, #flashMessage, .message, .error-message, .error').allInnerTexts().catch(() => []))
        .map(t => t.replace(/\s+/g, ' ').trim())
        .filter(t => t && t !== '×' && !/Disabled cases list temporary/i.test(t))
        .join(' / ');
}

function checkId(caseId) {
    const id = String(caseId).trim();
    if (!/^\d{6,10}$/.test(id)) throw new SolvupError(`Invalid Solvup case id: ${caseId}`, 'BAD_INPUT');
    return id;
}

const label = (code) => `${code} ${SOLVUP_STATUS_TEXT[code] ?? ''}`.trim();

/** 打开详情页并确认起点。返回 null = 可以做；返回对象 = 已经是目标状态 */
async function openAt(page, client, id, from, target) {
    step('Open case');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const status = await readStatus(page);
    if (status.code == null) throw new SolvupError(`Solvup: case ${id} page has no readable status ("${status.text}")`, 'UNEXPECTED_PAGE');
    if (status.code === target) return {id, from: status.code, to: target, changed: false, channel: 'already'};
    if (!from.includes(status.code)) {
        throw new SolvupError(`Solvup: case ${id} is at ${label(status.code)}; this step needs ${from.map(label).join(' or ')}`, 'NOT_AVAILABLE');
    }
    return null;
}

async function submitAndCheck(page, client, id, form, target) {
    step('Submit');
    const button = form.locator('[type=submit]').first();
    if (!(await button.count())) throw new SolvupError(`Solvup: no submit button on the form for case ${id}`, 'UNEXPECTED_PAGE');
    await submitAndWait(page, () => button.click(), 'status form');
    const flash = await flashText(page);

    step('Check status');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const after = await readStatus(page);
    if (after.code !== target) {
        throw new SolvupError(`Solvup: case ${id} is at ${after.text ?? 'unknown'} after submitting for ${label(target)}${flash ? ` (portal said: ${flash})` : ''}`, 'NOT_SAVED');
    }
    return {flash: flash || null};
}

/** 只填看得见的字段（门户按单选 / 下拉切换显示，隐藏的不该填） */
async function fillIfVisible(locator, value) {
    if (value == null || value === '') return false;
    if (!(await locator.count()) || !(await locator.first().isVisible())) return false;
    await locator.first().fill(String(value));
    return true;
}

/** 3 → 4：门户的 "Item Received" 按钮（表单带隐藏的 status=4 和 notes） */
export async function markReceived(page, client, caseId, {notes} = {}) {
    const id = checkId(caseId);
    const done = await openAt(page, client, id, [2, 3], 4);
    if (done) return done;
    const form = page.locator('form[action*="/requests/change_status/"]').filter({has: page.locator('input[type=hidden][name="data[Request][status]"][value="4"]')}).first();
    if (!(await form.count())) throw new SolvupError(`Solvup: case ${id} has no "Item Received" form`, 'NOT_AVAILABLE');
    if (notes) await form.locator('[name="data[Request][notes]"]').evaluate((el, v) => { el.value = v; }, String(notes));
    const res = await submitAndCheck(page, client, id, form, 4);
    return {id, to: 4, changed: true, channel: 'portal', ...res};
}

/** 状态 4 的表单（单选 8 = Vendor / 5 = Consumer） */
async function liabilityForm(page, id) {
    const form = page.locator('form[action*="/requests/change_status/"]').filter({has: page.locator('input[type=radio][name="data[Request][status]"]')}).first();
    if (!(await form.count())) throw new SolvupError(`Solvup: case ${id} has no assessment form (Vendor / Consumer)`, 'NOT_AVAILABLE');
    return form;
}

/** 4 → 8：厂商责任（保修）接受，填维修单号（SO） */
export async function acceptResolution(page, client, caseId, {reference, notes, reason} = {}) {
    const id = checkId(caseId);
    if (!notes) throw new SolvupError('Notes are required', 'BAD_INPUT');
    const done = await openAt(page, client, id, [4], 8);
    if (done) return done;
    const form = await liabilityForm(page, id);
    step('Fill form');
    await form.locator('input[type=radio][name="data[Request][status]"][value="8"]').check();
    await fillIfVisible(form.locator('[name="data[Request][repair_change_reason]"]'), reason || notes);
    await fillIfVisible(form.locator('[name="data[Request][repairer_reference_number]"]'), reference);
    await form.locator('[name="data[Request][notes]"]').fill(String(notes));
    const res = await submitAndCheck(page, client, id, form, 8);
    return {id, to: 8, changed: true, channel: 'portal', ...res};
}

/** 4 / 6 → 5：消费者责任，报价（金额字符串或数字，总额 = 三项相加） */
export async function createQuote(page, client, caseId, {parts, labour, freight, reference, notes, reason, dryRun} = {}) {
    const id = checkId(caseId);
    if (!notes) throw new SolvupError('Notes are required', 'BAD_INPUT');
    const amounts = [parts, labour, freight].map(v => Number(v ?? 0));
    if (amounts.some(n => !Number.isFinite(n) || n < 0)) throw new SolvupError(`Invalid quote amounts: ${[parts, labour, freight].join(' / ')}`, 'BAD_INPUT');
    const total = amounts.reduce((a, b) => a + b, 0);
    const done = await openAt(page, client, id, [4, 6], 5);
    if (done) return done;
    const form = await liabilityForm(page, id);
    step('Fill form');
    await form.locator('input[type=radio][name="data[Request][status]"][value="5"]').check();
    await fillIfVisible(form.locator('[name="data[Request][repair_change_reason]"]'), reason || notes);
    const money = (n) => n.toFixed(2);
    for (const [name, value] of [['quote_parts', amounts[0]], ['quote_labour', amounts[1]], ['quote_freight', amounts[2]]]) {
        const filled = await fillIfVisible(form.locator(`[name="data[Request][${name}]"]`), money(value));
        if (!filled) throw new SolvupError(`Solvup: the ${name} box did not show after choosing Consumer on case ${id}`, 'UNEXPECTED_PAGE');
    }
    await fillIfVisible(form.locator('[name="data[Request][quote_total]"]'), money(total));
    await fillIfVisible(form.locator('[name="data[Request][repairer_reference_number]"]'), reference);
    await form.locator('[name="data[Request][notes]"]').fill(String(notes));
    if (dryRun) {
        // 演练：填好不提交，返回看得见的字段和截图（报价是对门店的正式报价，先核对再真发）
        const filled = await form.evaluate(f => [...f.querySelectorAll('input,select,textarea')]
            .filter(e => e.type !== 'hidden' && e.offsetParent !== null && (e.type !== 'radio' || e.checked))
            .map(e => ({name: e.name, tag: e.tagName.toLowerCase(), type: e.type, value: e.value,
                options: e.tagName === 'SELECT' ? [...e.options].map(o => o.value + '=' + o.text.trim()) : undefined})));
        const shot = await form.screenshot().catch(() => null);
        return {id, dryRun: true, changed: false, total: money(total), filled, screenshot: shot ? `data:image/png;base64,${shot.toString('base64')}` : null};
    }
    const res = await submitAndCheck(page, client, id, form, 5);
    return {id, to: 5, changed: true, channel: 'portal', total: money(total), ...res};
}

/** 门户 outcome 下拉的值 */
export const RECTIFY_OUTCOMES = {
    repaired: 'repair',                    // Yes, the fault could be replicated, Repaired
    replaced: 'replace',                   // Yes, the fault could be replicated, Replaced
    notReplicated: 'return',               // No, the fault could not be replicated
    replaceCredit: 'replace-credit',       // Store to replace, with pending credit
    unrepaired: 'return-un-rerepaired',    // Returning to store un-repaired
};
const FAULTS = ['battery', 'powersupply', 'screen', 'firmware', 'logicboard', 'keyboard', 'speaker', 'hdd', 'other'];

/**
 * 8 → 34：维修结果。outcome 用 RECTIFY_OUTCOMES 的键；修好的要勾故障部位（faults: ['screen', …]），
 * faultSource（consumer / manufacturer）只在门户显示这个下拉时填（消费者责任的单）。
 */
export async function rectify(page, client, caseId, {outcome, faults = [], faultOther, faultSource, notes} = {}) {
    const id = checkId(caseId);
    const value = RECTIFY_OUTCOMES[outcome];
    if (!value) throw new SolvupError(`Unknown outcome "${outcome}" (use one of: ${Object.keys(RECTIFY_OUTCOMES).join(', ')})`, 'BAD_INPUT');
    if (!notes) throw new SolvupError('Notes are required', 'BAD_INPUT');
    const bad = faults.filter(f => !FAULTS.includes(f));
    if (bad.length) throw new SolvupError(`Unknown fault(s): ${bad.join(', ')} (use: ${FAULTS.join(', ')})`, 'BAD_INPUT');

    const done = await openAt(page, client, id, [8], 34);
    if (done) return done;
    const form = page.locator('form[action*="/requests/change_status/"]').filter({has: page.locator('[name="data[Request][outcome]"]')}).first();
    if (!(await form.count())) throw new SolvupError(`Solvup: case ${id} has no rectification form`, 'NOT_AVAILABLE');

    step('Fill form');
    await form.locator('[name="data[Request][outcome]"]').selectOption(value);
    const source = form.locator('[name="data[Request][fault_source]"]');
    if (await source.isVisible().catch(() => false)) {
        if (!faultSource) throw new SolvupError(`Solvup asks for the fault source (consumer / manufacturer) on case ${id}`, 'BAD_INPUT');
        await source.selectOption(faultSource);
    }
    for (const f of faults) {
        const box = form.locator(`input[type=checkbox][name="data[Request][fault_${f}]"]`);
        if (!(await box.isVisible().catch(() => false))) throw new SolvupError(`Solvup: the "${f}" fault box is not shown for outcome "${outcome}" on case ${id}`, 'UNEXPECTED_PAGE');
        await box.check();
    }
    if (faults.includes('other')) await fillIfVisible(form.locator('[name="data[Request][fault_other_description]"]'), faultOther || notes);
    await form.locator('[name="data[Request][notes]"]').fill(String(notes));
    const res = await submitAndCheck(page, client, id, form, 34);
    return {id, to: 34, changed: true, channel: 'portal', outcome, ...res};
}

/** 34 → 9：寄回门店。courier 可以是门户下拉的 id，也可以是名字（不分大小写，包含即可，如 "Australia Post"） */
export async function sendToStore(page, client, caseId, {courier, connote, notes} = {}) {
    const id = checkId(caseId);
    if (!connote) throw new SolvupError('Connote is required', 'BAD_INPUT');
    if (!courier) throw new SolvupError('Courier is required', 'BAD_INPUT');
    const done = await openAt(page, client, id, [34], 9);
    if (done) return done;
    const form = page.locator('#form_replace');
    if (!(await form.count())) throw new SolvupError(`Solvup: case ${id} has no dispatch form`, 'NOT_AVAILABLE');

    step('Fill form');
    const select = form.locator('[name="data[Request][courier_id]"]');
    const options = await select.locator('option').evaluateAll(os => os.map(o => ({value: o.value, text: o.textContent.trim()})));
    const wanted = String(courier).trim().toLowerCase();
    const option = options.find(o => o.value === String(courier).trim()) ?? options.find(o => o.value && o.text.toLowerCase() === wanted)
        ?? options.find(o => o.value && o.text.toLowerCase().includes(wanted));
    if (!option) throw new SolvupError(`Solvup has no courier "${courier}" (options: ${options.filter(o => o.value).map(o => o.text).join(', ')})`, 'BAD_INPUT');
    await select.selectOption(option.value);
    await form.locator('[name="data[Request][con_note]"]').fill(String(connote).trim());
    await form.locator('[name="data[Request][notes]"]').fill(String(notes || `Sent back to store. Connote: ${connote}`));
    const res = await submitAndCheck(page, client, id, form, 9);
    return {id, to: 9, changed: true, channel: 'portal', courier: option.text, connote: String(connote).trim(), ...res};
}
