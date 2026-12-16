/**
 * 把 SO 号填进 Solvup 详情页的 "Repair Reference Number"（表单 /requests/update_ra/<id>，字段 vendor_ra）。
 * = API 的 REPAIRER_REFERENCE。已经是这个值就不提交。提交后重新读一遍核对，对不上就报错。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

async function flashText(page) {
    return (await page.locator('.alert, #flashMessage, .message, .error-message').allInnerTexts().catch(() => []))
        .map(t => t.replace(/\s+/g, ' ').trim()).filter(t => t && t !== '×').join(' / ');
}

export async function setSolvupReference(page, client, caseId, reference) {
    const id = String(caseId).trim();
    const ref = String(reference ?? '').trim();
    if (!/^\d{6,10}$/.test(id)) throw new SolvupError(`Invalid Solvup case id: ${caseId}`, 'BAD_INPUT');
    if (!ref) throw new SolvupError('Reference number is empty', 'BAD_INPUT');

    step('Open case');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const input = page.locator('form[action*="/requests/update_ra/"] [name="data[Request][vendor_ra]"]');
    if (!(await input.count())) {
        throw new SolvupError(`Solvup: case ${id} has no "Repair Reference Number" form on its page (status may not allow it)`, 'NOT_AVAILABLE');
    }
    const before = (await input.inputValue()).trim();
    if (before === ref) return {id, reference: ref, before, changed: false, channel: 'already'};

    step('Save reference');
    await input.fill(ref);
    const form = page.locator('form[action*="/requests/update_ra/"]');
    await Promise.all([
        page.waitForLoadState('domcontentloaded'),
        form.locator('[type=submit], button').first().click(),
    ]);
    await page.waitForLoadState('networkidle', {timeout: 15000}).catch(() => {});
    const flash = await flashText(page);

    step('Check reference');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const after = (await page.locator('[name="data[Request][vendor_ra]"]').inputValue().catch(() => '')).trim();
    if (after !== ref) {
        throw new SolvupError(`Solvup: reference on case ${id} is "${after}" after saving "${ref}"${flash ? ` (portal said: ${flash})` : ''}`, 'NOT_SAVED');
    }
    return {id, reference: ref, before, changed: true, flash: flash || null, channel: 'portal'};
}
