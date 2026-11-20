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

    await editLink.click();

    const title = rightContentsFrame.getByText('SERVICE ORDER DETAIL INFORMATION');
    // await businessPage.pause();
    try {
        await title.waitFor({state: 'visible', timeout: 8000});

        return {
            success: true,
        };
    } catch (e) {
        // 调用方都直接往下走，不看返回值，所以这里必须抛错，否则后面的步骤会在错的页面上乱点
        throw new Error(`Could not open service order ${data.vendorRa}: SERVICE ORDER DETAIL INFORMATION did not appear`);
    }
}
