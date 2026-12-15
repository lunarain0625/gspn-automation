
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

export async function searchPartsByModel(businessPage, data) {

    await businessPage.waitForLoadState('domcontentloaded');
    await businessPage.waitForSelector('iframe[name="leftMenus"]');

    const rightContentsFrame = getRightContentsFrame(businessPage);
    const leftMenuScrollFrame = getLeftMenuScrollFrame(businessPage);

    // await businessPage
    //     .locator('iframe[name="leftMenus"]')
    //     .contentFrame().locator('img[onclick*="goHome"]').click();

    const display = await leftMenuScrollFrame
        .locator('[id="Master Data"]')
        .evaluate(el => getComputedStyle(el).display);

    if (display !== 'block') {
        await leftMenuScrollFrame
            .getByRole('cell', {name: 'Primary Database'})
            .click();
    }
    const subDisplay = await leftMenuScrollFrame
        .locator('[id="Material Information"]')
        .evaluate(el => getComputedStyle(el).display);
    if (subDisplay !== 'block') {
        await leftMenuScrollFrame
            .locator('[id="Master Data_1"]')
            .click();
    }

    // 点菜单会重新加载 rightContents；上一个任务可能就停在 Parts Search，不等新页面会填到旧页面上
    const navigation = businessPage
        .waitForEvent('framenavigated', {predicate: f => f.name() === 'rightContents', timeout: 15000})
        .catch(() => null);
    await leftMenuScrollFrame.getByRole('cell', {
        name: 'Parts Search',
        exact: true
    }).click();
    const frame = await navigation;
    if (frame) await frame.waitForLoadState('domcontentloaded').catch(() => {});

    // 以前搜两次：先按机型搜（出来"再搜索"栏才看得到关键字框），再填关键字、取消 "Main Parts" 勾选触发第二次搜索，
    // GSPN 每次 3～5 秒。关键字框和勾选框其实一开始就在页面上（只是藏着），搜索时一起提交，
    // 所以先把它们设好、只搜一次（2026-12-15 实测结果一样，8.7～10.5 秒 → 4～4.6 秒）。
    const searchLink = rightContentsFrame.getByRole('link', {name: 'Search'});
    const loading = rightContentsFrame.locator('#progressloading');
    const resultPanel = rightContentsFrame.locator('#reSearchTBody');

    await rightContentsFrame.locator('#Model').waitFor({state: 'visible'});
    for (let attempt = 1; attempt <= 3; attempt++) {
        await rightContentsFrame.locator('#Model').fill(data.modelName);
        await rightContentsFrame.locator('body').evaluate((el, keyword) => {
            document.getElementById('partDesc').value = keyword;
            document.getElementById('mainParts').checked = false;   // 不只看 key parts
        }, data.keyword ?? '');
        await searchLink.click();
        await loading.waitFor({state: 'visible', timeout: 3000}).catch(() => {});
        await loading.waitFor({state: 'hidden', timeout: 30000}).catch(() => {});

        if (await resultPanel.isVisible().catch(() => false)) break;
        // 型号不对时 GSPN 显示 "No Data Found"，再搜也一样
        const noData = await rightContentsFrame.getByText('No Data Found').isVisible().catch(() => false);
        if (noData) throw new Error(`GSPN has no parts for model ${data.modelName} (No Data Found) — check the model code`);
        if (attempt === 3) throw new Error(`GSPN parts search for model ${data.modelName} showed no results after 3 tries`);
        console.log(`⚠️ Parts search for ${data.modelName} showed nothing, retrying (${attempt}/3)`);
    }

    const parts = await rightContentsFrame.locator('#searchContentTableBody_part tr').evaluateAll(rows => {
        return rows
            .map(row => {
                const tds = row.querySelectorAll('td');

                const price = tds[9]?.textContent?.trim() ?? '';

                // 第10列为空，跳过
                if (!price) return null;

                return {
                    partNo: tds[2]?.textContent?.trim() ?? '',
                    partName: tds[3]?.textContent?.trim() ?? '',
                    gspnPrice: parseFloat(price),
                    stock: (tds[10]?.textContent?.trim() ?? '').toUpperCase() === 'YES',
                };
            })
            .filter(Boolean);
    });

    console.log(`🔎 ${parts.length} priced parts for ${data.modelName} "${data.keyword ?? ''}"`);

    return {
        success: true,
        parts
    }
}
