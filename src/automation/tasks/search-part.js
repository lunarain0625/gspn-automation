export async function searchPart(context, config, keyword) {
    console.log('🔎 Searching part:', keyword);

    // 创建一个新的独立 page
    const page = await context.newPage();

    try {
        await page.goto(config.partsSearchUrl + `?dataMode=D&partNo=${keyword}`);

        // 等价格元素出现。配件号不存在时这个元素永远不出现：15 秒就放弃，并带上页面上的提示
        const priceLocator = page.locator('#unitPrice');
        try {
            await priceLocator.waitFor({state: 'visible', timeout: 15000});
        } catch {
            // 会话过期时这里会跳到登录页：报成登录问题（main-app 会暂停任务等重新登录），不要算成配件查不到
            if (/login|index\.jsp/i.test(page.url()) || await page.locator('input[name="LOGIN_ID"]').count().catch(() => 0)) {
                throw new Error('GSPN session expired: the part page redirected to the login page');
            }
            const pageText = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
            const hint = pageText.match(/(no data[^.]*|not found[^.]*|invalid[^.]*|does not exist[^.]*)/i)?.[1];
            throw new Error(`GSPN shows no unit price for part ${keyword}${hint ? `: ${hint}` : ''}`);
        }

        // 获取价格文本，例如 "230.70 [AUD]"
        const rawPrice = (await priceLocator.textContent())?.trim() || '';

        // 只保留数字部分
        const price = parseFloat(rawPrice.replace(/[^0-9.]/g, ''));

        if (Number.isNaN(price)) {
            throw new Error(`GSPN unit price for part ${keyword} is not a number: "${rawPrice}"`);
        }

        console.log('💰 Price:', price);

        return {
            success: true,
            partNo: keyword,
            rawPrice,
            price
        };
    } finally {
        await page.close();
    }
}
