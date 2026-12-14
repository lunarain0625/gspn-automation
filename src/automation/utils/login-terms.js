/**
 * MFA 通过后 GSPN 有时（大约每月一次）不直接进 main.jsp，而是停在 mfaLogin.do 上
 * 要求重新同意条款。同一个页面里有几份，按 GSPN 自己的 init() 决定先显示哪份：
 *
 * - NDA（#divNdaAgree）：勾 checkNdaAgree，在 #typeComment 里抄一遍 #baseNda
 *   （"I have read and understood"），点 Submit → insertNda()；成功后 GSPN 弹一句
 *   提示，然后自己提交到 reLogin.do 进首页。
 * - 隐私政策（#divAgree）：勾 checkAgree，点 Agree → doAgree('S')；成功后 GSPN 弹提示，
 *   再切到 NDA。
 * - 中国区的 SCIC 版本（#divAgreeSCIC）：全部同意 → doAgreeSCIC('A')。我们用不到，顺手兼容。
 *
 * 这里只点"同意"。页面上的 confirm 只有"不同意就登出"一种，一律拒绝。
 */

const DASHBOARD_RE = /\/main\.jsp/;

async function visible(page, selector) {
    return page.locator(selector).first().isVisible().catch(() => false);
}

/** 当前页面上显示的是哪份条款；没有就返回 null。 */
export async function detectLoginTerms(page) {
    if (await visible(page, '#divNdaAgree')) return 'nda';
    if (await visible(page, '#divAgreeSCIC')) return 'privacy-scic';
    if (await visible(page, '#divAgree')) return 'privacy';
    return null;
}

/** 同意当前显示的那份条款并提交。返回处理的是哪份，没有条款返回 null。 */
export async function acceptLoginTerms(page) {
    const kind = await detectLoginTerms(page);
    if (!kind) return null;

    console.log(`📜 GSPN is asking to accept terms after login (${kind}), accepting`);

    if (kind === 'nda') {
        const phrase = await page.locator('#baseNda').inputValue();
        await page.locator('#typeComment').fill(phrase);
        await page.locator('input[name="checkNdaAgree"]').check();
        await page.locator('#divNdaAgree a[onclick*="insertNda"]').click();
    } else if (kind === 'privacy') {
        await page.locator('input[name="checkAgree"]').check();
        await page.locator('#divAgree a[onclick*="doAgree"]').click();
    } else {
        await page.locator('input[name="agreeSCIC"]').check();
        await page.locator('#divAgreeSCIC a[onclick*="doAgreeSCIC(\'A\')"]').click();
    }

    return kind;
}

/**
 * 等 MFA 结束进到 main.jsp，途中遇到条款页就自动同意。
 * 返回 {ok, accepted: [...处理过的条款], messages: [...GSPN 弹的提示]}。
 */
export async function waitForDashboardAcceptingTerms(page, timeoutMs) {
    const accepted = [];
    const messages = [];
    const deadline = Date.now() + timeoutMs;

    // 条款页的提示（"保存成功"之类）要点掉，否则后面的跳转不会发生。
    // confirm 只认欢迎框点 OK（它写着"访问过钓鱼网站请点 Cancel"）；
    // 其他 confirm（"不同意就登出？"、"要报告钓鱼网站吗？"）一律拒绝。
    const onDialog = async dialog => {
        const text = dialog.message();
        const type = dialog.type();
        messages.push(text);
        console.log(`💬 GSPN (login, ${type}): ${text.split('\n')[0]}`);
        try {
            if (type === 'confirm' && !/Welcome to Samsung Electronics GSPN/i.test(text)) await dialog.dismiss();
            else await dialog.accept();
        } catch {
            // 已经被别人处理了
        }
    };
    page.on('dialog', onDialog);

    try {
        let lastKind = null;
        let lastSubmitAt = 0;

        while (Date.now() < deadline) {
            if (page.isClosed()) return {ok: false, accepted, messages};
            if (DASHBOARD_RE.test(page.url())) return {ok: true, accepted, messages};

            const kind = await detectLoginTerms(page);
            // 同一份条款刚提交过就先等 GSPN 回应，别连点
            if (kind && (kind !== lastKind || Date.now() - lastSubmitAt > 15000)) {
                try {
                    await acceptLoginTerms(page);
                    accepted.push(kind);
                    lastKind = kind;
                    lastSubmitAt = Date.now();
                } catch (error) {
                    console.warn(`⚠️ Could not accept GSPN terms (${kind}): ${error.message}`);
                }
            }

            await page.waitForURL(DASHBOARD_RE, {timeout: 1000}).catch(() => {});
        }

        return {ok: DASHBOARD_RE.test(page.url()), accepted, messages};
    } finally {
        page.off('dialog', onDialog);
    }
}
