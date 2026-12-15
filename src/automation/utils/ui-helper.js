// clickUntil 点击后检查"好了没"的间隔
const READY_POLL_MS = 250;

export async function clickUntil({
                                     trigger,
                                     page,
                                     isReady,
                                     maxAttempts = 5,
                                     clickDelay = 100,
                                     settleTimeoutMs = 3000, //查询ready状态前等待的时间，避免页面还没稳定就去查询ready状态
                                     actionLabel = 'trigger',
                                     loadingOverlay = page.locator('iframe[name="rightContents"]')
                                         .contentFrame().locator('#progressloading'),
                                     readyTimeoutMs = 10000 //每轮点击后等待的最大时间
                                 }) {
    await trigger.waitFor({state: 'visible'});
    await trigger.scrollIntoViewIfNeeded();
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        console.log(`🔁 ${actionLabel} click attempt ${attempt}`);
        await loadingOverlay.waitFor({
            state: 'hidden',
            timeout: 10000
        }).catch(() => {
        });
        try {
            await trigger.click({delay: clickDelay, force: true});
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);

            console.error(`⚠️ ${actionLabel} click failed on attempt ${attempt}: ${message}`);

            // Sometimes Playwright reports click failure,
            // but the UI action was actually triggered successfully.
            const readyAfterClickFailure = await isReady().catch(() => false);

            if (readyAfterClickFailure) {
                console.log(`✅ ${actionLabel} already ready after click failure`);
                return;
            }

            if (message.includes('intercepts pointer events')) {
                console.log(`⚠️ ${actionLabel} click intercepted by overlay, waiting and retrying...`);

                await loadingOverlay.waitFor({
                    state: 'hidden',
                    timeout: 10000
                }).catch(() => {
                });

                await page.waitForTimeout(settleTimeoutMs);
                continue;
            }

            throw error;
        }
        // 点完以后短间隔轮询"好了没"，好了立刻走；readyTimeoutMs 内都没好才重点。
        // 以前是每 settleTimeoutMs（默认 3 秒）查一次，事情早就好了也要干等。
        const startedAt = Date.now();
        while (Date.now() - startedAt < readyTimeoutMs) {
            await loadingOverlay.waitFor({
                state: 'hidden',
                timeout: 10000
            }).catch(() => {
            });
            const ready = await isReady().catch(() => false);
            if (ready) {
                console.log(`✅ ${actionLabel} click effective (${Date.now() - startedAt}ms)`);
                return;
            }
            if (page.isClosed?.()) break;
            await page.waitForTimeout(READY_POLL_MS).catch(() => {});
        }
        console.log(`⏱️ ${actionLabel} not ready after ${readyTimeoutMs}ms, clicking again`);
    }

    throw new Error(`Step "${actionLabel}" did not complete after ${maxAttempts} attempts`);
}

export async function clickUntilEditable({
                                             trigger,          // 要点击的元素
                                             targetInput,      // 用来判断是否成功的 input
                                             page,
                                             maxAttempts = 3
                                         }) {
    await trigger.waitFor({state: 'visible'});
    await trigger.scrollIntoViewIfNeeded();

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        console.log(`🔁 click attempt ${attempt}`);

        await trigger.click({delay: 100});
        await page.waitForTimeout(500);

        const isEditable = await targetInput.evaluate((el) => {
            const input = /** @type {HTMLInputElement} */ (el);
            return !input.disabled && !input.readOnly;
        }).catch(() => false);

        if (isEditable) {
            console.log('✅ click effective');
            return;
        }
    }

    throw new Error('❌ Click did not activate target input');
}

export async function clickUntilVisible({
                                            trigger,
                                            target,
                                            page,
                                            maxAttempts = 5,
                                            clickDelay = 100,
                                            settleTimeoutMs = 3000,
                                            actionLabel = 'trigger',
                                            loadingOverlay,
                                            readyTimeoutMs
                                        }) {
    return clickUntil({
        trigger,
        page,
        maxAttempts,
        clickDelay,
        settleTimeoutMs,
        actionLabel,
        loadingOverlay,
        readyTimeoutMs,
        isReady: async () => await target.isVisible().catch(() => false)
    });
}

export async function clickUntilEnabled({
                                            trigger,
                                            target,
                                            page,
                                            maxAttempts = 3,
                                            clickDelay = 100,
                                            settleTimeoutMs = 500,
                                            actionLabel = 'trigger',
                                            loadingOverlay,
                                            readyTimeoutMs = 4000
                                        }) {
    return clickUntil({
        trigger,
        page,
        maxAttempts,
        clickDelay,
        settleTimeoutMs,
        actionLabel,
        loadingOverlay,
        readyTimeoutMs,
        isReady: async () => {
            return await target.evaluate((el) => {
                const element = /** @type {HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement} */ (el);
                return !element.disabled && !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true';
            }).catch(() => false);
        }
    });
}

export async function findFirstVisible(locator) {
    const count = await locator.count();

    for (let i = 0; i < count; i++) {
        const candidate = locator.nth(i);
        const visible = await candidate.isVisible().catch(() => false);
        if (visible) {
            return candidate;
        }
    }

    return null;
}

export async function getVisibleElementById(page, id, elementLabel = id) {
    const matches = page.locator(`#${id}`);
    const element = await findFirstVisible(matches);

    if (!element) {
        throw new Error(`Visible ${elementLabel} not found`);
    }

    return element;
}

export async function fillVisibleInputById(page, id, value, elementLabel = id) {
    const element = await getVisibleElementById(page, id, elementLabel);
    const retries = 3;
    for (let i = 0; i < retries; i++) {
        try {
            await element.waitFor({
                state: 'visible',
                timeout: 5000,
            });
            await element.scrollIntoViewIfNeeded();
            await element.click({
                timeout: 5000,
            });
            await element.fill(value, {
                timeout: 5000,
            });
            return element;
        } catch (e) {
            if (i === retries - 1) {
                throw e;
            }
            await element.page().waitForTimeout(500);
        }
    }
}

export async function selectVisibleOptionById(page, id, value, elementLabel = id) {
    const element = await getVisibleElementById(page, id, elementLabel);
    await element.selectOption(value);
    return element;
}

/**
 * GSPN 的 Confirm Notice 弹层（同一台机有未结单之类的提示），出现就点 Save。
 * waitMs：等它出现多久。在 clickUntil 的 isReady 里轮询调用时传 0 —— 只看一眼，
 * 不然每次检查都要白等。
 */
export async function handleConfirmNotice(page, waitMs = 3000) {

    const rightFrame = page
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    const confirmNotice = rightFrame.locator("#divConfirmNotice");

    if (waitMs > 0) {
        await confirmNotice.waitFor({state: 'visible', timeout: waitMs}).catch(() => {
        });
    }

    if (!(await confirmNotice.isVisible().catch(() => false))) {
        return false;
    }

    const message = await confirmNotice
        .locator('#tbodyConfirmNotice')
        .innerText()
        .catch(() => '');

    console.log('⚠️ Confirm Notice:', message);

    await confirmNotice
        .getByRole('link', {name: 'Save'})
        .click();

    console.log('✅ Confirm Notice Save clicked');
    return true;
}

/** 保修提示弹层（Repair Completed 时出现），出现就点 Repair Completed。waitMs 同上。 */
export async function handleWarrantyNotice(page, waitMs = 30000) {

    const rightFrame = page
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    const confirmNotice = rightFrame.locator("#divWtyNoticeInfo");

    if (waitMs > 0) {
        await confirmNotice.waitFor({state: 'visible', timeout: waitMs}).catch(() => {
        });
    }

    if (!(await confirmNotice.isVisible().catch(() => false))) {
        return false;
    }

    const message = await confirmNotice
        .locator('#tbodyWtyNotice')
        .innerText()
        .catch(() => '');

    console.log('⚠️ Warranty Notice:', message);

    await confirmNotice
        .getByRole('link', {name: 'Repair Completed'})
        .click();

    console.log('✅ Warranty Notice Repair Completed clicked');
    return true;
}


export async function waitForLoadingOverlay(page) {
    const loadingOverlay = page.locator('iframe[name="rightContents"]')
        .contentFrame().locator('#progressloading');
    await loadingOverlay.waitFor({state: 'visible', timeout: 3000}).catch(() => {
    });
    await loadingOverlay.waitFor({state: 'hidden', timeout: 15000}).catch(() => {
    });
}

// 保修检查期间出现这些提示不代表有维修记录（redo），不用去等维修记录窗口
const HARMLESS_WTY_DIALOGS = /Please Input the Purchase Date|Please check Date|first activation date/i;

/**
 * 点 Warranty Check 直到出结果，并盯住"一个月内有维修记录"的窗口。
 *
 * GSPN 源码（setWtyCheck → serial_search）：写入保修结果的同一段脚本里，redo 时先弹提示框，
 * 提示框关掉后再 window.open 维修记录窗口。所以检查期间出现过"不认识"的弹窗才去等窗口（最多 5 秒），
 * 没有就直接返回 —— 以前是每次都固定等 3 秒。提示框文案是多语言资源 MSG_00101，不按文案判断。
 *
 * 返回维修记录窗口（没有就是 null），调用方负责读完关掉。
 */
export async function warrantyCheckWatchingRepeat({page, trigger, isReady, actionLabel = 'Warranty Check', readyTimeoutMs = 8000, settleTimeoutMs}) {
    let suspiciousDialog = null;
    const dialogWatcher = dialog => {
        const message = dialog.message();
        if (!HARMLESS_WTY_DIALOGS.test(message)) suspiciousDialog = message;
        // 挂了监听器 Playwright 就不自动关弹窗；没别人处理的话弹窗会一直挂着把页面卡死。兜底关掉（已处理过的会抛错，吞掉）
        setTimeout(() => { dialog.dismiss().catch(() => {}); }, 1200);
    };
    let popupPage = null;
    const pageWatcher = p => {
        popupPage = p;
    };
    page.on('dialog', dialogWatcher);
    page.context().on('page', pageWatcher);
    try {
        // clickUntil 自己会点；以前调用方还先单独点一次，GSPN 要查两遍保修
        await clickUntil({trigger, page, actionLabel, readyTimeoutMs, settleTimeoutMs, isReady});
        if (suspiciousDialog && !popupPage) {
            console.log(`⚠️ dialog during warranty check: ${suspiciousDialog} — waiting for repair history window`);
            const deadline = Date.now() + 5000;
            while (!popupPage && Date.now() < deadline) await page.waitForTimeout(100);
        }
    } finally {
        page.off('dialog', dialogWatcher);
        page.context().off('page', pageWatcher);
    }
    if (popupPage) await popupPage.waitForLoadState('domcontentloaded').catch(() => {});
    return popupPage;
}

/**
 * 改工单状态并选原因。选状态后 GSPN 用 Ajax 重新加载原因列表；连续切两次状态时
 * 两份结果可能先后到达、旧的晚到会把新的盖掉（2026-12-11 实测：ST025 时先出 HP 列表、0.8 秒后才换成 HE 列表）。
 * 以前固定等 1 秒；现在等列表里出现目标原因、且 300ms 内不再变化再选，选完再确认没被冲掉。
 */
export async function selectStatusAndReason(rightFrame, statuses, reason, {timeoutMs = 8000, stableMs = 300} = {}) {
    for (const status of statuses) {
        await rightFrame.locator('#STATUS').selectOption(status);
    }
    const reasonSelect = rightFrame.locator('select[name="REASON"]');
    const signature = () => reasonSelect.evaluate(el => [...el.options].map(o => o.value).join(',')).catch(() => '');

    const deadline = Date.now() + timeoutMs;
    for (let round = 1; round <= 3; round++) {
        let last = await signature();
        let stableSince = Date.now();
        while (Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 50));
            const now = await signature();
            if (now !== last) {
                last = now;
                stableSince = Date.now();
            } else if (now.split(',').includes(reason) && Date.now() - stableSince >= stableMs) {
                break;
            }
        }
        if (!last.split(',').includes(reason)) {
            throw new Error(`Reason ${reason} not offered for status ${statuses.at(-1)} (GSPN offers: ${last || 'nothing'})`);
        }
        await reasonSelect.selectOption(reason);
        await new Promise(r => setTimeout(r, 150));
        if (await reasonSelect.inputValue().catch(() => '') === reason) return;
        console.log(`↩️ reason ${reason} was reset by a late reload, selecting again (${round}/3)`);
    }
    throw new Error(`Reason ${reason} kept being reset after choosing status ${statuses.at(-1)}`);
}

/**
 * 工单页（修改 SO）上点 Warranty Check，等 GSPN 真的做完。
 * 页面顺序（2026-12-11 抓包）：查型号 → 查 Knox Guard（外部服务，实测 2 秒，慢时更久）→ 购买日期提示
 * → ServiceOrderWtyCheckCmd（真正的保修检查）→ 回调里再查 ADH → 收起遮罩。
 * 以前点完只等最多 3 秒遮罩、再看 #IN_OUT_WTY 有没有值；可这一格建活时就有值，Knox Guard 一慢就当成做完了，
 * 保存时 GSPN 报"保修条件变了"。现在等 ServiceOrderWtyCheckCmd 的响应。
 */
/**
 * 收起 GSPN 的 jQuery 日期选择器。填购买日期时光标进了日期框就会弹日历；线上窗口小（1280×720），
 * 日历正好盖住 Warranty Check 按钮，点不到（2026-12-15 三单失败，报"GSPN did not answer after 3 tries"）。
 */
export async function closeDatepicker(rightFrame) {
    await rightFrame.locator('body').evaluate(() => {
        const $ = window.jQuery;
        try { if ($?.datepicker?._hideDatepicker) $.datepicker._hideDatepicker(); } catch { /* 没有日历就算了 */ }
        const div = document.getElementById('ui-datepicker-div');
        if (div) div.style.display = 'none';
        if (document.activeElement && /DATE/i.test(document.activeElement.id || '')) document.activeElement.blur();
    }).catch(() => {});
}

export async function clickWarrantyCheckAndWait({page, rightFrame, button, timeoutMs = 30000}) {
    const started = Date.now();
    const loading = rightFrame.locator('#progressloading');
    // 上一步（删配件 / 改状态）留下的遮罩没收起时点不动按钮，先等它
    await loading.waitFor({state: 'hidden', timeout: 15000}).catch(() => {});
    await closeDatepicker(rightFrame);
    const response = page.waitForResponse(
        r => (r.request().postData() || '').includes('cmd=ServiceOrderWtyCheckCmd'),
        {timeout: timeoutMs},
    );
    // 点击失败时这个等待就没人 await 了，必须先挂上 catch，否则超时会变成未处理的拒绝把进程带走
    response.catch(() => {});
    try {
        await button.click({timeout: 10000});
    } catch (error) {
        // Playwright 的 call log 里写着是谁挡住了按钮 / 按钮是否可见，带上方便查
        const why = String(error.message).split('\n')
            .filter(line => /intercepts|not visible|not enabled|detached|waiting for|element is/i.test(line))
            .slice(-3).map(line => line.trim()).join(' / ');
        throw new Error(`Warranty Check button could not be clicked${why ? ` (${why})` : ''}`);
    }
    await response;
    // 回调 setWtyCheck 还会查 ADH 信息，查完收起遮罩
    await page.waitForTimeout(150);
    await loading.waitFor({state: 'hidden', timeout: 15000}).catch(() => {});
    console.log(`🛡️ warranty check done in GSPN (${Date.now() - started}ms)`);
}

/**
 * 读工单页的 #STATUS 和 REASON。2026-12-15 实测：工单一打开原因就已经填好，
 * 以前读状态后固定等 1 秒再读原因。现在原因下拉有选项就读，最多等 3 秒兜底。
 */
export async function readStatusAndReason(rightFrame, {timeoutMs = 3000} = {}) {
    const status = await rightFrame.locator('#STATUS').inputValue();
    const reasonSelect = rightFrame.locator('select[name="REASON"]');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const ready = await reasonSelect.evaluate(el => el.options.length > 0).catch(() => false);
        if (ready) break;
        await new Promise(r => setTimeout(r, 100));
    }
    const reason = await reasonSelect.inputValue().catch(() => '');
    return {status, reason};
}
