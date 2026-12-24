import {clickUntil, findFirstVisible, handleConfirmNotice} from '../utils/ui-helper.js';
import {step} from '../utils/progress.js';
import {FIELDS, planCustomer, wantedCustomer} from '../utils/customer.js';

/**
 * GSPN 客户窗口（SVCPopCustomerSearch.jsp）：建活页的 Search 和工单页的 Change 打开的是同一个。
 * 工单上的邮箱 / 地址只是显示客户资料，不能在工单上改（2026-12-24 实看），要补 / 要改只能在这里点 Change 改客户资料。
 */
const overlay = (page2) => page2.locator('#pagingProcess, #progressloading').first();

/** 选中一个客户并等详情加载完，返回 GSPN 上现在的资料。列表收起来以后也能用 */
export async function loadCustomer(page2, bp) {
    // 先清掉旧的 jsonObj，不然重新读同一个客户时会把上一次的结果当成新的
    await page2.evaluate((n) => { jsonObj = null; window.selectCustomer(n); }, bp);
    return loadedCustomer(page2, bp);
}

export async function loadedCustomer(page2, bp) {
    await page2.waitForFunction(
        (no) => typeof jsonObj !== 'undefined' && jsonObj?.dataLists?.[0]?.CONSUMER === no,
        bp, {timeout: 15000, polling: 150},
    );
    await overlay(page2).waitFor({state: 'hidden', timeout: 10000}).catch(() => {});
    return page2.evaluate(() => {
        const d = jsonObj.dataLists[0];
        const v = (k) => String(d[k] ?? '').trim();
        return {email: v('EMAIL'), address: v('STREET1'), suburb: v('DISTRICT') || v('CITY'), city: v('CITY'), postCode: v('POST_CODE'), state: v('REGION_CODE')};
    });
}

/**
 * 客户资料跟平台对一遍：空的补上；不一样的不动、报回去，除非 overwrite 里有这一组。
 * 结束时窗口停在客户详情，可以直接 Confirm。存没存进去以重新读到的为准。
 */
export async function syncCustomer(page2, bp, current, data, overwrite = []) {
    const plan = planCustomer(current, wantedCustomer(data), overwrite);
    if (!plan.fill.length) return {filled: [], different: plan.different};

    step('Updating the GSPN customer');
    const messages = [];
    const onDialog = (dialog) => {
        messages.push(dialog.message().replace(/\s+/g, ' ').trim());
        dialog.accept().catch(() => {});
    };
    page2.on('dialog', onDialog);
    let failure = null;
    try {
        await fillChangeForm(page2, plan.fill, current, overwrite);
        const saved = page2.waitForResponse((r) => r.request().method() === 'POST' && /operate\.do/.test(r.url()), {timeout: 20000});
        saved.catch(() => {});
        await page2.locator('#divbuttonchangesave').getByRole('link', {name: 'Save'}).click({timeout: 5000});
        await (await saved).finished();
        await overlay(page2).waitFor({state: 'hidden', timeout: 10000}).catch(() => {});
    } catch (error) {
        failure = error.message.split('\n')[0];
    } finally {
        page2.off('dialog', onDialog);
    }

    const now = await loadCustomer(page2, bp);
    const isSaved = ({field, value}) => now[field].toLowerCase() === value.toLowerCase();
    const filled = plan.fill.filter(isSaved);
    const missing = plan.fill.filter((f) => !isSaved(f));
    if (missing.length) {
        const why = [failure, ...messages].filter(Boolean).join(' / ') || 'GSPN gave no reason';
        console.warn(`⚠️ customer ${bp}: ${missing.map((f) => f.field).join(', ')} not saved: ${why}`);
        if (overwrite.length) throw new Error(`GSPN did not change customer ${bp} (${missing.map((f) => f.field).join(', ')}): ${why}`);
    }
    console.log(`👤 customer ${bp}: updated ${filled.map((f) => f.field).join(', ') || 'nothing'}`);
    return {
        filled,
        different: [...plan.different, ...missing.map((f) => ({field: f.field, group: FIELDS.find((x) => x.field === f.field).group, gspn: now[f.field], platform: f.value}))],
    };
}

async function fillChangeForm(page2, fill, current, overwrite) {
    const form = page2.locator('#divcustomerchange');
    await page2.locator('#divbuttonchange').getByRole('link', {name: 'Change'}).click({timeout: 5000});
    await form.locator('#EMAIL').waitFor({state: 'visible', timeout: 10000});
    // 保存是整张表单一起存的：旧资料（姓名、电话、州……）没全带出来就存，会把 GSPN 上的清空。对得上才往下走
    await page2.waitForFunction(() => {
        const d = jsonObj?.dataLists?.[0];
        const at = (k) => document.querySelector(`#divcustomerchange #${k}`)?.value.trim();
        return d && at('CONSUMER') === d.CONSUMER
            && ['NAME_FIRST', 'NAME_LAST', 'HOME_PHONE', 'OFFICE_PHONE', 'MOBILE_PHONE', 'EMAIL', 'STREET1', 'STREET2', 'STREET3', 'DISTRICT', 'CITY', 'POST_CODE', 'REGION_CODE', 'COUNTRY']
                .every((k) => !String(d[k] ?? '').trim() || at(k) === String(d[k]).trim());
    }, null, {timeout: 8000, polling: 150}).catch(() => {
        throw new Error('the Change form did not load the customer\'s current details, so nothing was saved');
    });
    for (const {field, value} of fill) {
        const input = form.locator(FIELDS.find((f) => f.field === field).selector);
        if (field === 'state') {
            const known = await input.locator(`option[value="${value}"]`).waitFor({state: 'attached', timeout: 3000}).then(() => true, () => false);
            if (!known && overwrite.includes('address')) throw new Error(`state ${value} is not in the GSPN list`);
            if (known) await input.selectOption(value, {timeout: 3000});
            continue;
        }
        // 有 Samsung account 的客户 GSPN 会锁住资料：fill 等不到可编辑就报错，不硬改
        await input.fill(value, {timeout: 3000});
        if (field === 'suburb' && current.city) await form.locator('#CITY').fill(value, {timeout: 3000});
    }
}

/** 点 Confirm：把客户填回工单页，窗口自己关 */
export async function confirmCustomer(page2, bp) {
    const confirmLinks = page2.getByRole('link', {name: 'Confirm'});
    let confirm = null;
    const until = Date.now() + 15000;
    while (!confirm && Date.now() < until) {
        confirm = await findFirstVisible(confirmLinks);
        if (!confirm) await page2.waitForTimeout(150);
    }
    if (!confirm) throw new Error(`customer ${bp}: Confirm did not appear after selecting it`);

    // 客户名下有预约单时 GSPN 会 confirm 问"要继续吗"——继续（不转预约单）
    const onDialog = dialog => {
        if (dialog.type() === 'confirm' && /prebooking/i.test(dialog.message())) dialog.accept().catch(() => {});
    };
    page2.on('dialog', onDialog);
    try {
        // doConfirm 把客户填回工单、取一下时间，然后自己关窗口。
        // 直接调页面自己的 doConfirm()：实测 Playwright 点这个 javascript: 链接窗口不关（2026-12-11）
        const closed = page2.waitForEvent('close', {timeout: 15000});
        await page2.evaluate(() => window.doConfirm()).catch(() => {}); // 窗口关掉时 evaluate 会报错，正常
        await closed;
    } finally {
        page2.off('dialog', onDialog);
    }
}

/**
 * 管理员点了 Overwrite GSPN：从工单页打开客户窗口，把邮箱 / 地址改成平台的，再保存一次工单。
 * 不动状态和维修信息。改的是 GSPN 客户资料，同一客户的其他工单也会看到新的。data.overwrite: ['email'] / ['address']
 */
export async function overwriteJobCustomer(businessPage, data) {
    const rightFrame = businessPage.locator('iframe[name="rightContents"]').contentFrame();
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});
    const bp = (await rightFrame.locator('#CONSUMER').first().inputValue()).trim();
    if (!/^\d+$/.test(bp)) throw new Error('This GSPN job has no customer number');

    step('Opening the GSPN customer');
    const change = rightFrame.locator('#divCustomer [onclick*="openCustomerSearchPop"]').first();
    if (!(await change.isVisible())) await rightFrame.getByRole('cell', {name: 'Customer Information'}).first().click();
    const popup = businessPage.waitForEvent('popup', {timeout: 15000});
    popup.catch(() => {});
    await change.click({timeout: 5000});
    const page2 = await popup;
    let check;
    try {
        await page2.waitForLoadState('load');
        check = await syncCustomer(page2, bp, await loadCustomer(page2, bp), data, data.overwrite);
        await confirmCustomer(page2, bp);
    } finally {
        if (!page2.isClosed()) await page2.close().catch(() => {});
    }

    let outcome = null; // GSPN 对保存工单的回答：成功，或拒绝的原话
    const onDialog = async (dialog) => {
        const message = dialog.message().replace(/\s+/g, ' ').trim();
        console.log('📦 Dialog:', message);
        if (message.includes('[GCIC] Success update.')) outcome = 'saved';
        else if (dialog.type() === 'alert') outcome ??= message;
        await dialog.accept().catch(() => {});
    };
    businessPage.on('dialog', onDialog);
    try {
        step('Saving the job');
        await clickUntil({
            trigger: rightFrame.locator('#divButtons').getByRole('button', {name: 'Save', exact: true}),
            page: businessPage, actionLabel: 'Customer Save', maxAttempts: 2, readyTimeoutMs: 15000,
            isReady: async () => {
                await handleConfirmNotice(businessPage, 0);
                return outcome !== null;
            },
        });
    } finally {
        businessPage.off('dialog', onDialog);
    }
    if (outcome !== 'saved') throw new Error(`The GSPN customer is updated, but the job was not saved: ${outcome}`);
    return {success: true, message: 'Customer details updated', customerCheck: check};
}
