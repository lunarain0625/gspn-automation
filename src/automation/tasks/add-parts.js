import {handleConfirmNotice} from "../utils/ui-helper.js";

/**
 * 等配件存进工单、工单重载完。顺序（2026-12-14 抓包）：保存返回 → 配件先出现在表里 →
 * 弹 "[GCIC] Success update." → 点掉后 rightContents 重载。所以光看配件表不够，得等重载完，
 * 否则下一步（建 PO / 改状态）会撞上正在重载的页面。期间出现 Confirm Notice 就立刻处理（它挡着保存）。
 * 以前是固定等 3 秒 Confirm Notice + 3 秒遮罩，也不核对配件到底加上没有。
 */
async function waitForPartsOnTicket(businessPage, rightFrame, partNos, saved, timeoutMs = 45000) {
    const started = Date.now();
    const loading = rightFrame.locator('#progressloading');
    let onTicket = [];
    let partsSeenAt = 0;

    while (Date.now() - started < timeoutMs) {
        await handleConfirmNotice(businessPage, 0).catch(() => false);

        onTicket = await rightFrame
            .locator('#partsTableBody [name="PARTS_CODE"]')
            .evaluateAll(inputs => inputs.map(input => input.value.trim()))
            .catch(() => []);
        const allThere = partNos.every(partNo => onTicket.includes(partNo));
        if (allThere && !partsSeenAt) partsSeenAt = Date.now();

        // 重载完 = 提示框之后 rightContents 换过页，且 #STATUS 在、遮罩没了。
        // 没等到提示框（GSPN 换了流程）就在配件出现 8 秒后放行；提示框后 10 秒还没重载也放行。
        const reloaded = saved.navigatedAt > saved.alertAt && saved.alertAt > 0;
        const settled = reloaded
            || (saved.alertAt && Date.now() - saved.alertAt > 10000)
            || (!saved.alertAt && partsSeenAt && Date.now() - partsSeenAt > 8000);

        if (allThere && settled
            && await rightFrame.locator('#STATUS').isVisible().catch(() => false)
            && !(await loading.isVisible().catch(() => false))) {
            console.log(`🧩 Parts on the ticket after ${Date.now() - started}ms (${reloaded ? 'reloaded' : 'no reload seen'}): ${onTicket.join(', ')}`);
            return;
        }

        await businessPage.waitForTimeout(250);
    }

    const missing = partNos.filter(partNo => !onTicket.includes(partNo));
    if (!missing.length) return; // 配件都在，只是没等到重载
    throw new Error(`Send To Ticket: ${missing.join(', ')} not on the ticket after ${timeoutMs / 1000}s (ticket has: ${onTicket.join(', ') || 'nothing'})`);
}

export async function addParts(businessPage, data) {

    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    // 1️⃣ 确保在正确页面（非常关键）
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});

    const addedPartNos = await rightFrame
        .locator('#partsTableBody [name="PARTS_CODE"]')
        .evaluateAll(inputs =>
            inputs.map(input => input.value.trim()).filter(Boolean)
        );

    const toAddPartNos = data.partNos.filter(
        partNo => !addedPartNos.includes(partNo)
    );
    console.log('Existing parts:', addedPartNos);
    console.log('Parts to add:', toAddPartNos);

    if (toAddPartNos.length === 0) {
        return {
            success: true,
            message: 'No parts to add'
        };
    }
    await rightFrame.locator('#LAB_TYPE').selectOption('L2');
    await rightFrame.locator('#IRIS_REPAIR_QCODE').selectOption('SRC500');
    await rightFrame.locator('#IRIS_REPAIR').selectOption('A');

    const partPagePromise = businessPage.waitForEvent('popup');
    await rightFrame.getByRole('link', {name: 'Parts & Repair Tips'}).click();
    const partPage = await partPagePromise;
    await partPage.locator('#progressloading').waitFor({state: 'hidden'});
    for (const partNo of toAddPartNos) {
        await partPage.getByRole('link', {name: 'Add'}).click();
        const lastRow = partPage.locator('#toInsertPartListTableBody tr').last();
        await lastRow.locator('[name="PARTS_CODE"]').fill(partNo);
        await lastRow.locator('[name="PARTS_QTY"]').fill('1');
    }
    partPage.once('dialog', async dialog => {
        console.log(dialog.message());
        await dialog.accept(); // 点确定
    });

    // Send To Ticket = 弹窗确认 → GSPN 保存配件（ZifGspnSvcModifyLmEHNCmd，约 3 秒）→ 业务页弹
    // "[GCIC] Success update." → 关掉后重载工单。提示框没人点就卡着不重载（记录器 1 秒后才替它关），
    // 所以这里立刻点掉。
    const saved = {alertAt: 0, navigatedAt: 0};
    const onSaved = async dialog => {
        if (!/Success update/i.test(dialog.message())) return;
        saved.alertAt = Date.now();
        await dialog.accept().catch(() => {});
    };
    const onNavigated = frame => {
        if (frame.name() === 'rightContents' && saved.alertAt) saved.navigatedAt = Date.now();
    };
    businessPage.on('dialog', onSaved);
    businessPage.on('framenavigated', onNavigated);

    try {
        await partPage.getByRole('link', {name: 'Send To Ticket'}).click();
        await waitForPartsOnTicket(businessPage, rightFrame, toAddPartNos, saved);
    } finally {
        businessPage.off('dialog', onSaved);
        businessPage.off('framenavigated', onNavigated);
    }

    return {
        success: true,
        message: 'Parts added to job successfully'
    };

}
