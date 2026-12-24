import {
    clickUntil,
    clickUntilVisible,
    warrantyCheckWatchingRepeat,
    fillVisibleInputById,
    findFirstVisible,
    selectVisibleOptionById
} from "../utils/ui-helper.js";
import {step} from "../utils/progress.js";
import {pickCustomer} from "../utils/customer.js";
import {confirmCustomer, loadCustomer, loadedCustomer, syncCustomer} from "./customer-popup.js";
import {formatGspnDate, isPhoneLockCase, normalizePhone, normalizeState, normalizeWarrantyResult} from "../utils/gspn-helper.js";

function getLeftMenuScrollFrame(businessPage) {
    return businessPage
        .locator('iframe[name="leftMenus"]')
        .contentFrame()
        .locator('iframe[name="b2BLeftMenuScroll"]')
        .contentFrame();
}

function getRightContentsFrame(businessPage) {
    return businessPage.locator('iframe[name="rightContents"]').contentFrame();
}

export async function openCreateServiceOrderPage(businessPage) {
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
        name: 'Create New Service Order',
        exact: true
    }).click();
}

export async function fillBaseOrderInfo(businessPage, rightContentsFrame, data, ascJobNo, repeat) {
    //切换到all products


    const allProduct = rightContentsFrame.locator('#rdoDisplayNonHHP')
    const inputDiv = rightContentsFrame.locator('#moretailid3')

    await clickUntilVisible({
        trigger: allProduct,
        target: inputDiv,
        page: businessPage,
        actionLabel: 'Switch to all products',
        settleTimeoutMs: 1000,
        readyTimeoutMs: 5000,
    })
    await rightContentsFrame
        .locator('#moretailid1')
        .locator('input[name="ASC_JOB_NO"]').fill(ascJobNo);
    //fill a model to activate imei checker
    // 先填一个占位型号激活 IMEI 校验；IMEI 查到后 GSPN 会把型号框换成这台机的真实型号（带颜色/渠道后缀）
    const PLACEHOLDER_MODEL = 'SM-S948B';
    const modelInput = rightContentsFrame.locator('#moretailid3')
        .locator('#MODEL');
    await modelInput.fill(PLACEHOLDER_MODEL);
    await modelInput.press('Enter');
    //fill imei input
    const serialInput = rightContentsFrame
        .locator('#moretailid3')
        .locator('input[name="SERIAL_NO"]');
    const imeiInput = rightContentsFrame
        .locator('#moretailid3')
        .locator('input[name="IMEI"]');
    // IMEI 无效时 GSPN 弹 "Invaild IMEI No."，先挂监听再回车，免得漏掉
    const invalidImeiDialog = businessPage.waitForEvent('dialog', {
        timeout: 15000,
        predicate: d => d.message().includes('Invaild IMEI No.'),
    }).catch(() => null);
    await serialInput.fill(data.productSerialNumber || '');
    await serialInput.press('Enter');
    await imeiInput.fill(data.productSerialNumber || '');
    await imeiInput.press('Enter');

    // 等 IMEI 查完：型号框变成真实型号，或者弹出 IMEI 无效。
    // 以前是等弹窗 3 秒 + 等加载遮罩"出现"——遮罩在回车后 0.2 秒内就闪过了，
    // 于是每单都耗满 30 秒默认超时（2026-12-11 本地实测）。
    const loading = rightContentsFrame.locator('#progressloading');
    const modelResolved = (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            const value = await modelInput.inputValue().catch(() => '');
            const busy = await loading.isVisible().catch(() => false);
            if (value && value !== PLACEHOLDER_MODEL && !busy) return 'model';
            await businessPage.waitForTimeout(150);
        }
        return 'timeout';
    })();
    const outcome = await Promise.race([modelResolved, invalidImeiDialog.then(d => d ?? modelResolved)]);
    if (outcome && typeof outcome === 'object') {
        const dialogMessage = outcome.message();
        throw new Error(`GSPN: ${dialogMessage.replace(/\s+/g, ' ').trim()} (serial / IMEI: ${data.productSerialNumber})`);
    }
    if (outcome === 'timeout') {
        console.warn(`⚠️ IMEI lookup: model still ${await modelInput.inputValue().catch(() => '?')} after 15s, continuing`);
    }

    step('Filling job details');
    //select service type
    await rightContentsFrame
        .locator('#moretailid3').locator('select[name="SERVICE_TYPE"]')
        .selectOption(data.source === 'SOLVUP' ? 'PS' : 'CI');

    //select collection point if solvup
    if (data.source === 'SOLVUP') {
        await rightContentsFrame.locator('#CC_CODE').selectOption('8282068226');
    }
    //select symptom category
    // 选上一级后下一级的选项是异步加载的（实测 0.1–0.3 秒）；selectOption 会等到选项出现，不用固定等待
    await rightContentsFrame.locator('select[name="SYMPTOM_CAT1"]').selectOption('L2');
    await rightContentsFrame.locator('select[name="SYMPTOM_CAT2"]').selectOption('02');
    await rightContentsFrame.locator('select[name="SYMPTOM_CAT3"]').selectOption('02');
    //fill customer info
    await rightContentsFrame
        .getByRole('textbox', {name: 'FIRST'})
        .fill(`${data.customerFirstName || ''}${repeat ? Math.floor(Math.random() * 100) : ''}`);
    await rightContentsFrame.getByRole('textbox', {name: 'LAST'}).fill(data.customerLastName || '');

    //click appointment time icon
    await rightContentsFrame.locator(
        'img[onclick*="setCurrentDateTime_AppDt"]'
    ).click();
    //click customer's request
    await rightContentsFrame.locator('#tdCustomerRequestDate > table > tbody > tr > td:nth-child(2) > div > img').click();
    //click unit received date
    await rightContentsFrame.locator('#UnitReceivedField > table > tbody > tr > td:nth-child(2) > div > img').click();
}

export async function openCustomerPopup(businessPage, rightContentsFrame) {
    const page2Promise = businessPage.waitForEvent('popup');
    await rightContentsFrame.getByRole('cell', {
        name: 'Search',
        exact: true
    }).nth(4).click();

    const page2 = await page2Promise;
    await page2.waitForLoadState('domcontentloaded');

    return page2;
}

async function activateCustomerForm(page2) {
    const newLink = page2.getByRole('link', {name: 'New'});
    const mobilePhoneInput = page2.locator('#divcustomercreate').locator('#MOBILE_PHONE');

    await clickUntilVisible({
        trigger: newLink,
        target: mobilePhoneInput,
        page: page2,
        actionLabel: 'New (customer form)',
        readyTimeoutMs: 5000
    });
}

export async function fillCustomerPopup(page2, data) {
    // 这几个框都没有异步联动（2026-12-11 实测：电话只有 onlyNumeric、邮编要回车才查地址），
    // 表单出现后直接填，不用每个框之间等 1 秒
    await activateCustomerForm(page2);
    await fillVisibleInputById(page2, 'MOBILE_PHONE', normalizePhone(data.customerPhone), 'MOBILE_PHONE input');
    await page2.locator('#divcustomercreate').locator('#EMAIL').fill(data.customerEmail || '');
    await page2.locator('#divcustomercreate').locator('#STREET1').fill(data.customerAddress || '');
    await page2.locator('#divcustomercreate').locator('#DISTRICT').fill(data.customerSuburb || '');

    if (!data.customerState && !data.customerPostCode) {
        return;
    }
    await selectVisibleOptionById(
        page2,
        'REGION_CODE',
        normalizeState(data.customerState || 'VIC'),
        'REGION_CODE select'
    ).catch(() => {
    });
    await fillVisibleInputById(page2, 'POST_CODE', data.customerPostCode || '', 'POST_CODE input');
}

const normName = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * 按电话在客户弹窗里搜，找到同名客户就直接选它（Confirm 只是把客户填回工单）。
 * 以前每单都点 New，同名同电话的客户一再新建，GSPN 保存工单时就要验证码，脚本只好给名字加随机数字重来，
 * 留下一堆 "Tech35 Elite"（2026-12-11 查到一个电话 23 条）。
 * 同名的有好几条时逐条看邮箱，优先用跟平台一致的那条（2026-12-24）；
 * 老资料空着的邮箱 / 地址用平台的补上，不一样的不动、放在 customerCheck 里报回平台。
 * 返回 {reused: true, bp, customerCheck} 或 {reused: false, reason}；出错由调用方退回 New。
 */
export async function reuseExistingCustomer(page2, data) {
    const phone = normalizePhone(data.customerPhone);
    const wanted = normName(`${data.customerFirstName || ''} ${data.customerLastName || ''}`);
    if (!phone || !wanted) return {reused: false, reason: 'no phone or name'};

    const loading = page2.locator('#pagingProcess, #progressloading');
    await page2.locator('#phone').fill(phone);
    const results = page2.locator('#searchContentTableBody a[href*="selectCustomer"]');
    await page2.locator('a[onclick*="displaySearch(0,0)"]').first().click();

    // 结果是 Ajax 填进表格的；"没有结果" 时表格里是一行提示文字
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const busy = await loading.first().isVisible().catch(() => false);
        const rows = await page2.locator('#searchContentTableBody tr').count().catch(() => 0);
        if (!busy && rows > 0) break;
        await page2.waitForTimeout(150);
    }

    const names = await results.allInnerTexts().catch(() => []);
    const matches = names.flatMap((n, i) => (normName(n) === wanted ? [i] : []));
    const index = matches[0] ?? -1;
    console.log(`👤 customer search ${phone}: ${names.length} found, ${index >= 0 ? `using "${names[index]}"` : 'no exact name match'}`);
    if (index < 0) return {reused: false, reason: `${names.length} customers with this phone, none named exactly "${wanted}"`};

    const link = results.nth(index);
    const bpOf = async (i) => (await results.nth(i).getAttribute('href').catch(() => ''))?.match(/selectCustomer\("?(\d+)/)?.[1] ?? null;
    let bp = await bpOf(index);
    // 选中一条后列表就收起来了，别的同名客户的号码要先记下
    const others = [];
    if (data.customerEmail) for (const i of matches.slice(1, 6)) others.push(await bpOf(i));
    await link.click();

    // Confirm 依赖页面里的 jsonObj（客户详情的 Ajax 结果）；没加载完就点会无效
    const candidates = [{bp, ...await loadedCustomer(page2, bp)}];
    for (const no of others.filter(Boolean)) candidates.push({bp: no, ...await loadCustomer(page2, no)});
    const chosen = pickCustomer(candidates, data.customerEmail);
    if (candidates.at(-1) !== chosen) await loadCustomer(page2, chosen.bp);
    if (candidates.length > 1) console.log(`👤 ${candidates.length} customers with this name, using ${chosen.bp}`);
    bp = chosen.bp;

    const customer = {
        email: data.customerEmail, address: data.customerAddress, suburb: data.customerSuburb,
        state: data.customerState, postCode: data.customerPostCode,
    };
    const customerCheck = await syncCustomer(page2, bp, chosen, {customer});
    await confirmCustomer(page2, bp);
    return {reused: true, bp, customerCheck};
}

async function saveCustomerPopup(page2) {
    const loadingOverlay = page2.locator('#progressloading');

    // GSPN legacy pages can contain duplicated or temporarily hidden Save links.
    // Pick the currently visible Save link instead of relying on a single role locator.
    await loadingOverlay.waitFor({state: 'hidden', timeout: 10000}).catch(() => {
    });

    const saveLinks = page2.getByRole('link', {name: 'Save'});
    const saveLinkCount = await saveLinks.count().catch(() => 0);
    console.log(`💾 Save links found: ${saveLinkCount}`);

    const saveLink = await findFirstVisible(saveLinks);

    if (!saveLink) {
        console.log('❌ Visible Save link not found. Current URL:', page2.url());
        throw new Error('Visible Save link not found in customer popup');
    }

    const confirmLinks = page2.getByRole('link', {name: 'Confirm'});

    await clickUntilVisible({
        trigger: saveLink,
        target: confirmLinks.first(),
        page: page2,
        actionLabel: 'Save',
        readyTimeoutMs: 8000,
        loadingOverlay
    });

    await loadingOverlay.waitFor({state: 'hidden', timeout: 10000}).catch(() => {
    });

    const confirmLink = await findFirstVisible(confirmLinks);

    if (!confirmLink) {
        console.log('❌ Visible Confirm link not found after Save. Current URL:', page2.url());
        throw new Error('Visible Confirm link not found after Save');
    }

    await clickUntil({
        trigger: confirmLink,
        page: page2,
        actionLabel: 'Confirm',
        readyTimeoutMs: 10000,
        loadingOverlay,
        isReady: async () => {
            if (page2.isClosed()) {
                return true;
            }

            const confirmStillVisible = await confirmLink.isVisible().catch(() => false);
            return !confirmStillVisible;
        }
    });
}

export async function runWarrantyCheck(businessPage, rightContentsFrame, data) {
    let overseasModel = false;
    const warrantyResultInput = rightContentsFrame.locator('#WTY_in_out');
    console.log(`purchaseDate: ${data.purchaseDate}, warrantyType: ${data.warrantyType}`);
    const purchaseDateInput = rightContentsFrame.locator('#PURCHASE_DATE');
    await purchaseDateInput.fill(formatGspnDate(data.purchaseDate));
    if (data.warrantyType === 'OW') {
        // SRC516-LOCK 要走 unlock，保修豁免选 VOID3-Phone Lock 而不是默认的撞击损坏
        await rightContentsFrame
            .locator('#WTY_EXCEPTION')
            .selectOption(isPhoneLockCase(data) ? 'VOID3' : 'VOID1');
    }

    async function readWarrantyResult() {
        const title = normalizeWarrantyResult(await warrantyResultInput.getAttribute('title').catch(() => ''));
        if (title) return title;

        const inputValue = normalizeWarrantyResult(await warrantyResultInput.inputValue().catch(() => ''));
        if (inputValue) return inputValue;

        const valueAttr = normalizeWarrantyResult(await warrantyResultInput.getAttribute('value').catch(() => ''));
        if (valueAttr) return valueAttr;

        const textContent = normalizeWarrantyResult(await warrantyResultInput.textContent().catch(() => ''));
        if (textContent) return textContent;

        return '';
    }

    await warrantyResultInput.waitFor({state: 'attached', timeout: 10000});

    //click warranty check link and wait for result to be IW or OW
    const warrantyCheckButton = rightContentsFrame.locator('#moretailid3').getByRole('link', {name: 'Warranty Check'});

    const popupPage = await warrantyCheckWatchingRepeat({
        page: businessPage,
        trigger: warrantyCheckButton,
        readyTimeoutMs: 8000,
        isReady: async () => {
            const result = await readWarrantyResult();
            return result === 'IW' || result === 'OW';
        }
    });
    if (popupPage) {
        const repeatSO = (await popupPage
            .locator('#searchContentTableBody tr')
            .first()
            .locator('td')
            .nth(1)
            .innerText()).trim();
        await popupPage.close();
        throw new Error('This Product has Repair history within 1 month. Please check repair history. The repeat SO is: ' + repeatSO + '.');
    }

    const checkResult = await readWarrantyResult();

    if (!checkResult) {
        throw new Error('Warranty check returned no result (IN_OUT_WTY is empty after Warranty Check)');
    }

    if (data.warrantyType === 'IW') {
        const currentException = await rightContentsFrame.locator('#WTY_EXCEPTION').inputValue().catch(() => '');
        if (currentException === 'VOID4') {
            // throw new Error('❌ Overseas model cannot be processed as IW');
            overseasModel = true;
        }

    }

    return {checkResult, overseasModel};
}

export async function createJob(businessPage, data, repeat = false) {
    console.log('🛠️ Creating Job:', data);

    await businessPage.waitForLoadState('domcontentloaded');
    await businessPage.waitForSelector('iframe[name="leftMenus"]');

    const rightContentsFrame = getRightContentsFrame(businessPage);

    // 建单页一打开、切到 All products 都会弹 "GD IQC is mandatory..." 之类的 alert。
    // alert 只有一个"确定"，没有可选的，立刻关掉；不然要等记录器 1 秒后才关，期间页面脚本是卡住的。
    // confirm 不在这里处理（要看内容决定），照旧由记录器兜底。
    const closeAlerts = dialog => {
        if (dialog.type() !== 'alert') return;
        console.log(`Dialog message: ${dialog.message()}`);
        dialog.dismiss().catch(() => {
        });
    };
    businessPage.on('dialog', closeAlerts);
    try {
        return await createJobOnPage(businessPage, rightContentsFrame, data, repeat);
    } finally {
        businessPage.off('dialog', closeAlerts);
    }
}

async function createJobOnPage(businessPage, rightContentsFrame, data, repeat) {
    step('Opening Create Service Order');
    await openCreateServiceOrderPage(businessPage);

    const solvupPrefix = 'TSOLVUP';
    const walkInPrefix = 'TWI';
    const phoneLockPrefix = 'FRP';

    // SRC516-LOCK 的单子按 FRP+IMEI后8位 编号，管理员据此认出要走 unlock 流程。
    // 位数跟 walk-in 保持一致（后8位），撞号概率也更低。
    // IMEI 和序列号在这套系统里是同一个值（上面 SERIAL_NO / IMEI 两个框填的都是它）。
    let ascJobNo = data.ascJobNo || (
        isPhoneLockCase(data)
            ? `${phoneLockPrefix}${String(data.productSerialNumber || '').slice(-8)}`
            : data.source === 'SOLVUP'
                ? `${solvupPrefix}${data.solvupId}`
                : `${walkInPrefix}${String(data.productSerialNumber || '').slice(-8)}`
    );

    step('Looking up the IMEI');
    await fillBaseOrderInfo(businessPage, rightContentsFrame, data, ascJobNo, repeat);
    step('Warranty check');
    const {checkResult, overseasModel} = await runWarrantyCheck(businessPage, rightContentsFrame, data);
    console.log('Warranty Check Result:', checkResult);
    if (checkResult !== data.warrantyType) {
        throw new Error(`Warranty check mismatch: GSPN says ${checkResult || '(no result)'}, case is ${data.warrantyType || '(not set)'}`);
    }

    step('Finding the customer');
    const page2 = await openCustomerPopup(businessPage, rightContentsFrame);
    // 第一次先找老客户；验证码重来那次（repeat）照旧新建、名字加数字
    let customer = {reused: false, reason: repeat ? 'retry after captcha' : null};
    if (!repeat) {
        customer = await reuseExistingCustomer(page2, data).catch(error => {
            console.log(`⚠️ could not reuse customer, creating a new one: ${error.message}`);
            return {reused: false, reason: error.message};
        });
    }
    if (!customer.reused) {
        if (page2.isClosed()) throw new Error('Customer popup closed before a customer was set');
        step('Creating the customer');
        await fillCustomerPopup(page2, data);
        step('Saving customer');
        await saveCustomerPopup(page2);
    }
    step(customer.reused ? 'Saving the job (existing customer)' : 'Saving the job');

    //Finally, save the service order and extract the service number from the confirmation message
    const saveLink = rightContentsFrame.getByRole('row', {
        name: 'CREATE NEW SERVICE ORDER     Save',
        exact: true
    }).getByRole('link')
    console.log('saveLink count: ', await saveLink.count());
    const orderCreatedMessage = rightContentsFrame.locator('#errTable');
    try {
        await clickUntilVisible({
            trigger: saveLink,
            page: businessPage,
            maxAttempts: 3,
            settleTimeoutMs: 1000,
            readyTimeoutMs: 3000,
            actionLabel: 'Save New Job',
            target: orderCreatedMessage
        })
    } catch (e) {
        const tableCaptcha = rightContentsFrame.locator('#tableCaptcha');
        if (await tableCaptcha.isVisible()) {
            // 验证码不交给人填：从头再建一次，新建客户、名字加随机数字（只影响 GSPN 里的客户名）
            console.log(`🔐 Captcha on save (${customer.reused ? `existing customer ${customer.bp}` : 'new customer'}), retrying with a new customer...`);
            if (repeat) throw new Error('GSPN asked for a captcha again after retrying with a new customer name');
            step('Captcha: retrying with a new customer');
            const retried = await createJobOnPage(businessPage, rightContentsFrame, data, true);
            return {...retried, customer: {...retried.customer, captchaFirst: true, firstAttempt: customer}};
        } else {
            throw e;
        }
    }
    let errorText = await rightContentsFrame
        .locator('#errBody')
        .textContent();
    const baseAscJobNo = ascJobNo;
    let suffixIndex = 0;
    while (errorText?.includes('[G-DD008 : ASC Job No already exists.]')) {
        if (suffixIndex >= 26) {
            throw new Error('Unable to resolve duplicate ASC Job No after exhausting A-Z suffixes');
        }
        const suffix = String.fromCharCode(65 + suffixIndex);
        suffixIndex++;
        ascJobNo = baseAscJobNo + suffix;
        console.log(`⚠️ ASC Job No already exists, retrying with ${ascJobNo}`);
        await rightContentsFrame
            .locator('#moretailid1')
            .locator('input[name="ASC_JOB_NO"]').fill(ascJobNo);
        await clickUntilVisible({
            trigger: saveLink,
            target: orderCreatedMessage,
            page: businessPage,
            maxAttempts: 1,
            actionLabel: 'Retry Save Job'
        });
        errorText = await rightContentsFrame
            .locator('#errBody')
            .textContent();
    }

    const serviceNo = errorText
        ?.match(/Order\s+was\s+created\s+by\s+No\.(\d+)/i)?.[1];
    console.log('Extracted service number:', serviceNo);
    if (!serviceNo) {
        // GSPN 把拒绝原因写在页面顶部的 #errBody（例如同一台机已有未结单），原样带回去
        const gspnError = errorText?.replace(/\s+/g, ' ').trim();
        throw new Error(gspnError
            ? `GSPN refused to create the job: ${gspnError}`
            : 'Service number not found in confirmation message');
    }
    return {
        success: true,
        checkResult,
        overseasModel,
        ascJobNo,
        serviceNo,
        // 存在 CaseAction.responsePayload 里，用来看复用老客户后还会不会要验证码
        customer: {reused: customer.reused, bp: customer.bp, reason: customer.reason, captcha: false},
        // 补了哪些、哪些两边不一样：平台据此记时间线 / 提醒管理员
        ...(customer.customerCheck ? {customerCheck: customer.customerCheck} : {})
    };
}
