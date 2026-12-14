import {clickUntilVisible, selectStatusAndReason} from "../utils/ui-helper.js";

export async function deliverGood(businessPage, data) {

    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    // 1️⃣ 确保在正确页面（非常关键）
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});

    const saveButton = rightFrame
        .locator('#divButtons')
        .getByRole('button', {name: 'Save'});

    //good delivered
    // 原因列表是选完状态后 Ajax 加载的，连着直接选会被刷新回第一项
    await selectStatusAndReason(rightFrame, ['ST040'], 'HG005');
    await rightFrame.locator('#SERVICE_IMG').click();

    const viewClaimButton = rightFrame
        .locator('#divButtons')
        .getByRole('button', {name: 'View Claim'});

    // 交付保存时 GSPN 会自动生成保修 claim，约 10 秒（2026-12-15 实测），然后弹
    // "Warranty Claim Created..."，点掉后工单重载出现 View Claim。以前 10 秒没看到就再点一次 Save，
    // 会被 GSPN 拒（"Another user is holding this Service Order"）。现在立刻点掉提示、最多等 40 秒才重点。
    const claimMessages = [];
    const onDialog = async dialog => {
        const message = dialog.message();
        if (/Warranty Claim/i.test(message)) claimMessages.push(message);
        await dialog.accept().catch(() => {});
    };
    businessPage.on('dialog', onDialog);
    try {
        await clickUntilVisible(
            {
                trigger: saveButton,
                page: businessPage,
                actionLabel: 'Save Goods Delivered',
                target: viewClaimButton,
                maxAttempts: 2,
                readyTimeoutMs: 40000
            }
        )
    } finally {
        businessPage.off('dialog', onDialog);
    }

    if (claimMessages.length) console.log(`🧾 GSPN on delivery: ${claimMessages.join(' / ')}`);

    return {
        success: true,
        message: 'Good delivered successfully',
        // 例：OW 单客户没地址时 GSPN 会报 "You Have Warranty Claim Error!"，交付本身已成功
        ...(claimMessages.length ? {gspnClaimMessage: claimMessages.join(' / ')} : {})
    };

}
