import {handleBillingCancel} from "./billing-job.js";
import {updateJobStatus} from "./update-job-status.js";


export async function resetJob(businessPage, data) {
    console.log('🔧 Checking if job need to be reset...');

    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();
    // 1️⃣ 确保在正确页面（非常关键）
    const status = rightFrame.locator('#STATUS')
    await status.waitFor({state: 'visible'});
    const statusValue = await status.inputValue().catch(() => '');
    if (statusValue === 'ST015') {
        console.log('new job, skipping reset...');
        return;
    }

    // check billing status
    const billingCancelButton = rightFrame
        .locator('#divButtons')
        .getByRole('button', {name: 'Billing Cancel', exact: true});
    if (await billingCancelButton.isVisible()) {
        console.log('Already Billing, canceling...');
        await handleBillingCancel(businessPage, rightFrame);
    }

    // check parts status
    if (data.partNos?.length === 0) {
        console.log('Parts not provided, checking existing parts...');
        const addedPartNos = await rightFrame
            .locator('#partsTableBody [name="PARTS_CODE"]')
            .evaluateAll(inputs =>
                inputs.map(input => input.value.trim()).filter(Boolean)
            );

        if (addedPartNos.length > 0) {
            console.log(`🗑️ Parts detected, removing ${addedPartNos.length} existing parts`);
            await deleteAllParts(businessPage, rightFrame);
        }
    }

    console.log("resetting job to pending status...")
    await updateJobStatus(businessPage, 'ST030', 'HP005');

}

/**
 * 从最后一行开始逐个删配件。删一行 = 确认框 → ServiceOrderPartsDeleteCmd（约 0.7 秒）→
 * "[WEB]Successfully Saved" → 工单重载（约 1 秒）（2026-12-14 抓包）。
 * 以前每行固定等 1 秒 + 等遮罩 3 秒；现在等到行数变少且重载完就删下一行。
 */
async function deleteAllParts(businessPage, rightFrame) {
    const rows = () => rightFrame.locator('#partsTableBody tr');

    for (let guard = 0; guard < 20; guard++) {
        const before = await rows().count();
        if (before === 0) return;
        const deleteBtn = rows().last().locator('a[name="partsDeleteBtn"]');
        if (await deleteBtn.count() === 0) {
            throw new Error(`Reset: part row ${before} has no Delete button in GSPN`);
        }

        const state = {savedAt: 0, navigatedAt: 0, messages: []};
        const onDialog = async dialog => {
            const message = dialog.message();
            state.messages.push(message);
            console.log(message);
            if (/Successfully Saved/i.test(message)) state.savedAt = Date.now();
            await dialog.accept().catch(() => {}); // 删除确认点确定
        };
        const onNavigated = frame => {
            if (frame.name() === 'rightContents' && state.savedAt) state.navigatedAt = Date.now();
        };
        businessPage.on('dialog', onDialog);
        businessPage.on('framenavigated', onNavigated);

        try {
            await deleteBtn.click();
            const started = Date.now();
            let done = false;
            while (Date.now() - started < 30000) {
                const reloaded = state.navigatedAt > 0 || (state.savedAt && Date.now() - state.savedAt > 8000);
                if (reloaded
                    && await rightFrame.locator('#STATUS').isVisible().catch(() => false)
                    && !(await rightFrame.locator('#progressloading').isVisible().catch(() => false))
                    && await rows().count().catch(() => before) < before) {
                    done = true;
                    break;
                }
                await businessPage.waitForTimeout(200);
            }
            if (!done) {
                throw new Error(`Reset: deleting part row ${before} did not finish in 30s`
                    + (state.messages.length ? ` (GSPN: ${state.messages.join(' / ')})` : ''));
            }
            console.log(`🗑️ Part row ${before} deleted (${Date.now() - started}ms)`);
        } finally {
            businessPage.off('dialog', onDialog);
            businessPage.off('framenavigated', onNavigated);
        }
    }
}
