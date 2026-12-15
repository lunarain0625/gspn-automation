export async function getJobSheet(businessPage) {

    const rightFrame = businessPage
        .locator('iframe[name="rightContents"]')
        .contentFrame();

    await rightFrame.locator('#STATUS').waitFor({state: 'visible'}).catch(() => {
    });


    const sendDocumentPagePromise = businessPage.waitForEvent('popup');
    await rightFrame.locator('#divButtons').getByRole('button', {name: 'Send Document'}).click();
    const sendDocumentPage = await sendDocumentPagePromise;
    await sendDocumentPage.locator('#progressloading').waitFor({state: 'hidden'});

    const sheetPagePromise = sendDocumentPage.waitForEvent('popup');
    const printButton = sendDocumentPage.locator('input[onclick="openSvcRequestPrintPop()"]');
    await printButton.click();
    const sheetPage = await sheetPagePromise;
    await sheetPage.locator('#progressloading').waitFor({state: 'hidden'});

    // 以前等 networkidle（本身就要 0.5 秒静默）再固定等 1 秒。工单上只有 logo / 二维码 / 条形码（genbc）几张图，
    // 页面 load 完、图片都解码好就可以打印（2026-12-15 实测 load 后 0.5 秒内全部完成）
    await sheetPage.waitForLoadState('load', {timeout: 30000}).catch(() => {});
    await sheetPage.waitForFunction(
        () => [...document.images].every(img => img.complete),
        null, {timeout: 10000, polling: 100},
    ).catch(() => console.warn('⚠️ Job sheet images still loading after 10s, printing anyway'));

    const pdfBuffer = await sheetPage.pdf({
        format: 'A4',
        printBackground: true,
    });

    await sheetPage.close();
    await sendDocumentPage.close();

    return {
        success: true,
        pdf: pdfBuffer.toString('base64'),
    };
}
