/**
 * 看 Billing 做没做：'todo'（有 Billing 按钮）/ 'done'（有 Billing Cancel）/ 'none'（两个都没有）。
 * 按钮是工单页加载完才画出来的：完工保存后页面在重载，直接 isVisible() 会读到"没有"，
 * 2026-12-15 TWI31098025 就因此被当成 "Billing not required" 跳过，交付时 GSPN 报
 * "Before Goods Delivered, Billing should be saved."。所以等按钮出来再判断。
 */
export async function billingState(rightFrame, timeoutMs = 8000) {
    const buttons = rightFrame.locator('#divButtons');
    const billing = buttons.getByRole('button', {name: 'Billing', exact: true});
    const cancel = buttons.getByRole('button', {name: 'Billing Cancel', exact: true});
    return await Promise.any([
        billing.waitFor({state: 'visible', timeout: timeoutMs}).then(() => 'todo'),
        cancel.waitFor({state: 'visible', timeout: timeoutMs}).then(() => 'done'),
    ]).catch(() => 'none');
}

/** 交付前补 Billing：没做就做，做过 / 不需要就跳过 */
export async function ensureBilled(businessPage) {
    const rightFrame = businessPage.locator('iframe[name="rightContents"]').contentFrame();
    if (await billingState(rightFrame, 5000) !== 'todo') return false;
    console.log('🧾 Billing was not saved yet, doing it before delivery');
    if (!await handleBilling(businessPage, rightFrame)) throw new Error('Billing (before delivery) did not complete');
    return true;
}

export async function billingJob(businessPage, data, {reopen} = {}) {
    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();
    await rightFrame.locator('#STATUS').waitFor({state: 'visible'});
    console.log('✅ Repair info updated, proceeding to billing...');

    let state = await billingState(rightFrame);
    if (state === 'none' && reopen) {
        console.log('↩️ No Billing button yet, opening the job again');
        await reopen();
        state = await billingState(rightFrame);
    }
    if (state === 'done') {
        return {success: true, message: 'Billing already saved'};
    }
    if (state === 'none') {
        console.log('ℹ️ No Billing / Billing Cancel button on the job: billing not required');
        return {
            success: true,
            message: 'Billing not required'
        }
    }

    const billingSuccess = await handleBilling(businessPage, rightFrame);
    if (!billingSuccess) {
        throw new Error('Billing did not complete');
    }

    return {
        success: true,
        message: 'Job completed successfully'
    };

}

export async function handleBilling(businessPage, rightFrame) {

    try {
        const billingButton = rightFrame
            .locator('#divButtons')
            .getByRole('button', {name: 'Billing'});
        let page2;
        for (let i = 0; i < 5; i++) {
            console.log(`🔄 Billing popup attempt ${i + 1}`);
            try {
                const existingPages = businessPage.context().pages().length;
                await billingButton.click();
                try {
                    await businessPage.context().waitForEvent('page', {
                        timeout: 3000
                    });
                } catch {
                }
                const allPages = businessPage.context().pages();
                if (allPages.length > existingPages) {
                    page2 = allPages[allPages.length - 1];
                }
                if (page2) {
                    console.log(`✅ Billing popup opened on attempt ${i + 1}`);
                    break;
                }
                console.log(`⚠️ No popup detected on attempt ${i + 1}`);
            } catch (err) {
                console.log(`⚠️ Billing click failed on attempt ${i + 1}: ${err.message}`);
            }
        }

        if (!page2) {
            throw new Error('Billing popup did not open');
        }
        page2.once('dialog', dialog => {
            console.log(`Dialog message: ${dialog.message()}`);
            dialog.dismiss().catch(() => {
            });
        });
        await page2.getByRole('link', {name: 'Save'}).click();
        // wait billing complete
        const billingCancel = rightFrame
            .locator('#divButtons')
            .getByRole('button', {name: 'Billing Cancel'});
        await billingCancel.waitFor({
            state: 'visible',
            timeout: 10000
        });
        console.log('✅ Billing success');
        return true;
    } catch (err) {
        console.log('❌ Billing failed:', err.message);
        return false;
    }
}

export async function handleBillingCancel(businessPage, rightFrame) {

    try {
        const billingCancelButton = rightFrame
            .locator('#divButtons')
            .getByRole('button', {name: 'Billing Cancel', exact: true});

        let page2;

        for (let i = 0; i < 5; i++) {

            console.log(`🔄 Billing popup attempt ${i + 1}`);

            try {

                const existingPages = businessPage.context().pages().length;

                await billingCancelButton.click();

                try {
                    await businessPage.context().waitForEvent('page', {
                        timeout: 3000
                    });
                } catch {
                }

                const allPages = businessPage.context().pages();
                if (allPages.length > existingPages) {
                    page2 = allPages[allPages.length - 1];
                }

                if (page2) {
                    console.log(`✅ Billing Cancel popup opened on attempt ${i + 1}`);
                    break;
                }

                console.log(`⚠️ No popup detected on attempt ${i + 1}`);

            } catch (err) {

                console.log(`⚠️ Billing Cancel click failed on attempt ${i + 1}: ${err.message}`);

            }
        }

        if (!page2) {
            throw new Error('Billing popup did not open');
        }
        page2.once('dialog', dialog => {
            console.log(`Dialog message: ${dialog.message()}`);
            dialog.accept().catch(() => {
            });
        });
        await page2.getByRole('link', {name: 'Cancel'}).click();
        // wait billing complete
        const billingButton = rightFrame
            .locator('#divButtons')
            .getByRole('button', {name: 'Billing', exact: true});
        await billingButton.waitFor({
            state: 'visible',
            timeout: 10000
        });
        console.log('✅ Billing Cancel success');
        return true;
    } catch (err) {
        console.log('❌ Billing Cancel failed:', err.message);
        return false;
    }
}
