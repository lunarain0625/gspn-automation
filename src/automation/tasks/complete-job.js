import {clickUntil, handleConfirmNotice, handleWarrantyNotice, selectStatusAndReason} from "../utils/ui-helper.js";

export async function completeJob(businessPage, data) {
    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    // 1️⃣ 确保在正确页面（非常关键）
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});

    //check warranty status
    await rightFrame.getByRole('cell', {name: 'Product Information'}).click();
    const checkResult = await rightFrame.locator('#IN_OUT_WTY').inputValue().catch(() => '');
    console.log('Warranty Check Result:', checkResult);
    if (checkResult !== data.warrantyType) {
        throw new Error(`Warranty mismatch on the job: GSPN shows ${checkResult || '(empty)'}, case is ${data.warrantyType || '(not set)'}`);
    }
    //check service type
    const type = await rightFrame.locator('#SERVICE_TYPE').inputValue().catch(() => '');
    console.log('Service Type:', type);

    //select engineer
    await rightFrame.locator('#ENGINEER').click();
    await rightFrame.locator('#sENGINEER').selectOption('8286036813');

    //change status to closed
    // 原因列表是选完状态后 Ajax 加载的，直接连着选会被刷新回第一项（11 号批量的"Monitoring/Aging"就是这么来的）
    await selectStatusAndReason(rightFrame, ['ST035'], 'HL005');

    const serviceImg = rightFrame.locator('#SERVICE_IMG');
    if (await serviceImg.isVisible().catch(() => false)) {
        await serviceImg.click();
    }

    const saveButton = rightFrame
        .locator('#divButtons')
        .getByRole('button', {name: 'Save'});

    let successDialogSeen = false;
    const dialogHandler = async dialog => {
        console.log('📦 Dialog:', dialog.message());
        if (dialog.message().includes('[GCIC] Success update.')) {
            successDialogSeen = true;
        }
        try {
            await dialog.accept();
        } catch {
        }
    };
    businessPage.on('dialog', dialogHandler);

    await clickUntil({
        trigger: saveButton,
        page: businessPage,
        actionLabel: '[Save Repair Completed]',
        readyTimeoutMs: 30000,
        isReady: async () => {
            // 轮询里只看一眼：以前每次检查都要等保修提示最多 30 秒 + 确认提示 3 秒
            await handleWarrantyNotice(businessPage, 0);
            await handleConfirmNotice(businessPage, 0);
            return successDialogSeen;
        }
    });

    businessPage.off('dialog', dialogHandler);

    return {
        success: true,
        message: 'Job completed successfully'
    };

}
