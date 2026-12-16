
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

    // 点菜单会让 rightContents 重新加载搜索页。2026-12-16 线上：号码填进去后页面才重载完，把框清空了，
    // 3 次 Unique Search 都被 GSPN 回 "Input the Service Order No…"。所以先等重载完，并且每次点搜索前确认框里有号码。
    const reloaded = businessPage.waitForEvent('framenavigated', {predicate: f => f.name() === 'rightContents', timeout: 8000}).catch(() => null);
    await leftMenuScrollFrame.getByRole('cell', {
        name: 'Service Order Management Light',
        exact: true
    }).click();
    if (await reloaded) await rightContentsFrame.locator('#service_order_no').waitFor({state: 'visible', timeout: 10000}).catch(() => {});

    const soInput = rightContentsFrame.locator('#service_order_no');
    const searchLink = rightContentsFrame.getByRole('link', {name: 'Unique Search'});
    const editLink = rightContentsFrame.getByRole('link', {name: 'Edit'});

    let found = false;
    for (let attempt = 1; attempt <= 3 && !found; attempt++) {
        if ((await soInput.inputValue().catch(() => '')) !== data.vendorRa) await soInput.fill(data.vendorRa);
        await searchLink.click({timeout: 5000}).catch(error => console.warn(`⚠️ Unique Search click failed (attempt ${attempt}): ${error.message.split('\n')[0]}`));
        found = await editLink.waitFor({state: 'visible', timeout: 6000}).then(() => true).catch(() => false);
        if (!found) console.log(`⏱️ Search service order ${data.vendorRa}: no result after attempt ${attempt}`);
    }
    if (!found) throw new Error(`Step "Search service order ${data.vendorRa}" did not complete after 3 attempts`);

    // Edit 偶尔点了没反应（2026-12-11 线上、12-14 本地各一次：8 秒内详情页没出来）。
    // 但 GSPN 慢的时候点是点上了，只是详情页要 6 秒以上才回来（12-15 实测），这时再点一次反而要多等 5 秒点击超时。
    // 所以盯着 rightContents 有没有发出导航请求：发了就耐心等（最多再 20 秒），真没反应才再点，最多 3 次。
    const title = rightContentsFrame.getByText('SERVICE ORDER DETAIL INFORMATION');
    let loadingSince = null;
    const onRequest = request => {
        if (request.isNavigationRequest() && request.frame().name() === 'rightContents') loadingSince ??= Date.now();
    };
    businessPage.on('request', onRequest);
    try {
        for (let attempt = 1; attempt <= 3; attempt++) {
            loadingSince = null;
            if (await editLink.isVisible().catch(() => false)) {
                await editLink.click({timeout: 5000}).catch(error => {
                    console.warn(`⚠️ Edit click on ${data.vendorRa} failed (attempt ${attempt}): ${error.message.split('\n')[0]}`);
                });
            }
            let opened = await title.waitFor({state: 'visible', timeout: 6000}).then(() => true).catch(() => false);
            if (!opened && loadingSince) {
                console.log(`⏳ Service order ${data.vendorRa} detail is still loading, waiting (attempt ${attempt})`);
                opened = await title.waitFor({state: 'visible', timeout: 20000}).then(() => true).catch(() => false);
            }
            if (opened) {
                if (attempt > 1) console.log(`✅ Service order ${data.vendorRa} opened on attempt ${attempt}`);
                return {success: true};
            }
            console.log(`⏱️ Service order ${data.vendorRa} detail not shown after Edit (attempt ${attempt}${loadingSince ? ', page did load something' : ', no page load started'})`);
        }
    } finally {
        businessPage.off('request', onRequest);
    }

    // 调用方都直接往下走，不看返回值，所以这里必须抛错，否则后面的步骤会在错的页面上乱点
    throw new Error(`Could not open service order ${data.vendorRa}: SERVICE ORDER DETAIL INFORMATION did not appear after 3 tries`);
}
