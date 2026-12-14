import {clickUntilVisible} from "../utils/ui-helper.js";

function getRightContentsFrame(businessPage) {
    return businessPage.locator('iframe[name="rightContents"]').contentFrame();
}

function getLeftMenuScrollFrame(businessPage) {
    return businessPage
        .locator('iframe[name="leftMenus"]')
        .contentFrame()
        .locator('iframe[name="b2BLeftMenuScroll"]')
        .contentFrame();
}

export async function findJob(businessPage, data) {

    await businessPage.waitForLoadState('domcontentloaded');
    await businessPage.waitForSelector('iframe[name="leftMenus"]');

    const rightContentsFrame = getRightContentsFrame(businessPage);
    const leftMenuScrollFrame = getLeftMenuScrollFrame(businessPage);

    const display = await leftMenuScrollFrame
        .locator('[id="Service Tracking"]')
        .evaluate(el => getComputedStyle(el).display);

    if (display !== 'block') {
        await leftMenuScrollFrame
            .getByRole('cell', {name: 'Service Tracking'})
            .click();
    }

    await leftMenuScrollFrame.getByRole('cell', {
        name: 'Service Order Management Light',
        exact: true
    }).click();

    await rightContentsFrame.locator('#service_order_no').fill(data.vendorRa);

    const searchLink = rightContentsFrame.getByRole('link', {name: 'Unique Search'});
    const editLink = rightContentsFrame.getByRole('link', {name: 'Edit'});

    await clickUntilVisible({
        trigger: searchLink,
        target: editLink,
        page: businessPage,
        maxAttempts: 3,
        actionLabel: `Search service order ${data.vendorRa}`,
        readyTimeoutMs: 5000
    })

    // Edit 偶尔点了没反应（2026-12-11 线上、12-14 本地各一次：8 秒内详情页没出来）。
    // 还在搜索结果页（Edit 还在）就再点，最多 3 次；点过去了 Edit 就没了，只等详情页。
    const title = rightContentsFrame.getByText('SERVICE ORDER DETAIL INFORMATION');
    for (let attempt = 1; attempt <= 3; attempt++) {
        if (await editLink.isVisible().catch(() => false)) {
            await editLink.click({timeout: 5000}).catch(error => {
                console.warn(`⚠️ Edit click on ${data.vendorRa} failed (attempt ${attempt}): ${error.message.split('\n')[0]}`);
            });
        }
        const opened = await title.waitFor({state: 'visible', timeout: 6000}).then(() => true).catch(() => false);
        if (opened) {
            if (attempt > 1) console.log(`✅ Service order ${data.vendorRa} opened on attempt ${attempt}`);
            return {success: true};
        }
        console.log(`⏱️ Service order ${data.vendorRa} detail not shown after Edit (attempt ${attempt})`);
    }

    // 调用方都直接往下走，不看返回值，所以这里必须抛错，否则后面的步骤会在错的页面上乱点
    throw new Error(`Could not open service order ${data.vendorRa}: SERVICE ORDER DETAIL INFORMATION did not appear after 3 tries`);
}
