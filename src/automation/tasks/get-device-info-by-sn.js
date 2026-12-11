import {warrantyCheckWatchingRepeat} from "../utils/ui-helper.js";
import {formatGspnDate} from "../utils/gspn-helper.js";

export async function getDeviceInfoBySn(page, serialNumber, purchaseDate, checkWarranty) {
    console.log('🔎 Get device info by serialNumber:', serialNumber);
    console.log('🔎 Get device info by purchaseDate:', purchaseDate);
    console.log('🔎 Get device info by checkWarranty:', checkWarranty);
    // 创建一个新的独立 page
    const menuFrame = page.locator('frame[name="menu"]').contentFrame();
    const popupPromise = page.waitForEvent('popup');
    await menuFrame.getByText('Business').click();

    const newBusinessPage = await popupPromise;
    await newBusinessPage.waitForSelector('iframe[name="leftMenus"]');

    try {

        const rightFrame = newBusinessPage.locator('iframe[name="rightContents"]').contentFrame();

        const leftMenuFrame = newBusinessPage
            .locator('iframe[name="leftMenus"]')
            .contentFrame()
            .locator('iframe[name="b2BLeftMenuScroll"]')
            .contentFrame();

        const display = await leftMenuFrame
            .locator('[id="Service Tracking"]')
            .evaluate(el => getComputedStyle(el).display);

        if (display !== 'block') {
            await leftMenuFrame
                .getByRole('cell', {name: 'Service Tracking'})
                .click();
        }

        await leftMenuFrame.getByRole('cell', {
            name: 'Create New Service Order',
            exact: true
        }).click();
        const imeiInput = rightFrame
            .getByRole('cell', {name: 'Service Tracking > Create New Service Order CREATE NEW SERVICE ORDER     Save'})
            .locator('#IMEI');

        await imeiInput.fill(serialNumber || '');
        await imeiInput.press('Enter');
        // 等 IMEI 查完：型号框有值。以前回车后立刻等遮罩"消失"，遮罩还没出现就直接读，可能读到空型号误报找不到
        const modelInput = rightFrame.locator('#searchFrmModel #MODEL');
        const loading = rightFrame.locator('#progressloading');
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            const value = await modelInput.inputValue().catch(() => '');
            if (value && !(await loading.isVisible().catch(() => false))) break;
            await newBusinessPage.waitForTimeout(150);
        }

        const deviceModel = await modelInput.inputValue();
        const productName = await rightFrame.locator('#model_desc').inputValue();

        // If device model is not found, return an error message
        if (!deviceModel) {
            return {
                success: false,
                message: `GSPN found no model for serial / IMEI ${serialNumber}. Check the number and try again.`
            }
        }

        if (checkWarranty !== 'true') {
            return {
                success: true,
                serialNumber,
                deviceModel,
                productName
            };
        }

        if (purchaseDate) {
            await rightFrame.locator('#PURCHASE_DATE').fill(formatGspnDate(purchaseDate));
            await rightFrame.locator('#PURCHASE_DATE').press('Tab');
        }

        const warrantyCheckButton = rightFrame.locator('#div_table_main').getByRole('link', {name: 'Warranty Check'});
        let repeatSO = null;
        const popupPage = await warrantyCheckWatchingRepeat({
            page: newBusinessPage,
            trigger: warrantyCheckButton,
            settleTimeoutMs: 1000,
            readyTimeoutMs: 5000,
            isReady: async () => {
                return await rightFrame.locator('#WTY_in_out').inputValue().catch(() => '');
            }
        });
        if (popupPage) {
            repeatSO = (await popupPage
                .locator('#searchContentTableBody tr')
                .first()
                .locator('td')
                .nth(1)
                .innerText()).trim();
            await popupPage.close();
        }

        const warrantyType = await rightFrame.locator('#WTY_in_out').inputValue().catch(() => '');
        const warranty = warrantyType === 'LP';
        const productDate = await rightFrame.locator('#PRODUCT_DATE').inputValue().catch(() => '');
        const warrantyDate = await rightFrame.locator('#NEW_LABOR_WT_D').inputValue().catch(() => '');
        const currentException = await rightFrame.locator('#WTY_EXCEPTION').inputValue().catch(() => '');
        const overseasModel = currentException === 'VOID4';

        console.log('🛡️ Warranty Type:', warrantyType);
        console.log('🛡️ Warranty:', warranty);
        console.log('🛡️ Product Date:', productDate);
        console.log('🛡️ Warranty Date:', warrantyDate);
        console.log('🛡️ Current Exception:', currentException);
        console.log('🛡️ Overseas Model:', overseasModel);
        console.log('📱 Device Model:', deviceModel?.trim());
        console.log('📦 Product Name:', productName?.trim());

        return {
            success: true,
            serialNumber,
            deviceModel,
            productName,
            warranty,
            productDate,
            warrantyDate,
            overseasModel,
            repeatSO
        };
    } finally {
        await newBusinessPage.close();
    }
}
