import {clickUntil, handleConfirmNotice, selectStatusAndReason} from "../utils/ui-helper.js";

export async function updateJobStatus(businessPage, status, reason) {

    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    // 1️⃣ 确保在正确页面（非常关键）
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});

    //change status
    await selectStatusAndReason(rightFrame, ['ST025', status], reason);


    //success dialog
    const successDialogPromise = businessPage.waitForEvent('dialog', {
        timeout: 15000,
        predicate: dialog => dialog.message().includes('[GCIC] Success update.')
    });

    // 保存成功后 GSPN 会重新加载工单页（rightContents 重新导航）。旧代码成功后还白等 3 秒，碰巧等过了重载；
    // 现在明确等重载完，否则下一步会在半加载的页面上操作（2026-12-11 实测填 PURCHASE_DATE 卡死）
    const reloaded = businessPage.waitForEvent('framenavigated', {
        predicate: frame => frame.name() === 'rightContents',
        timeout: 20000,
    }).catch(() => null);

    const acceptDialogs = async dialog => {
        console.log('📦 Dialog:', dialog.message());

        try {
            await dialog.accept();
        } catch {
        }
    };
    businessPage.on('dialog', acceptDialogs);

    try {
    await clickUntil({
        trigger: rightFrame.locator('#divButtons').getByRole('button', {name: 'Save'}),
        page: businessPage,
        actionLabel: 'Update Save',
        readyTimeoutMs: 15000,
        isReady: async () => {
            // 先处理 Confirm Notice（只看一眼，clickUntil 每 250ms 会再来）
            await handleConfirmNotice(businessPage, 0);

            // 再看成功弹窗来了没有：没来就算没好
            try {
                const dialog = await Promise.race([
                    successDialogPromise,
                    new Promise((_, reject) => setTimeout(() => reject(new Error('no dialog yet')), 250)),
                ]);
                console.log('dialog checked in isReady:', dialog.message());
                return dialog.message().includes('[GCIC] Success update.');
            } catch {
                return false;
            }
        }
    });
    } finally {
        businessPage.off('dialog', acceptDialogs);
    }

    const started = Date.now();
    const frame = await Promise.race([reloaded, new Promise(r => setTimeout(() => r(null), 5000))]);
    if (frame) {
        await frame.waitForLoadState('load', {timeout: 20000}).catch(() => {});
    }
    await rightFrame.locator('#STATUS').waitFor({state: 'visible', timeout: 20000});
    await rightFrame.locator('#progressloading').waitFor({state: 'hidden', timeout: 15000}).catch(() => {});
    console.log(`🔄 job page ${frame ? 'reloaded' : 'did not reload'} after status save (${Date.now() - started}ms)`);

    return {
        success: true,
        message: 'job status updated successfully'
    };
}
