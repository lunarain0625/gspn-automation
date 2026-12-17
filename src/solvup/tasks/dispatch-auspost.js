/**
 * 寄回门店（34 → 9），用门户的 "Automated Courier Booking"：Solvup 在门店的 Auspost 账号上自动约 StarTrack 上门取件、出面单，
 * 不用我们填运单号（另一种手填运单号的见 change-status.js 的 sendToStore）。
 *
 * 门户流程（/js/site.js）：#courier-selector 下拉选 "Automated Courier Booking"（data-api）→ 弹 "Courier booking" 窗口
 * （.courier-popup-window，表单 #api-change-status-form）→ 填尺寸重量等 → Confirm 发 AJAX POST /request_shipments/saveAPIBooking，
 * 返回 {error, messages[], courierName, shipmentId}，成功 5 秒后刷新页面。
 *
 * ⚠️ 这一步会真的下快递单，不是幂等的：失败也不自动重试（"Error connecting to server. Booking may still have taken place."），
 * 已经是 9 就返回 already。尺寸单位厘米、重量公斤（门户提示填错会多收很多钱）。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';
import {statusCodeFromText} from '../utils/status-codes.js';

export const AUSPOST_DEFAULTS = {pickupName: 'Startrack Driver', bookingName: 'GEEK REPUBLIC', pickupArea: 'Front'};
const PICKUP_AREAS = {front: 'Front', back: 'Back', others: 'Others', other: 'Others'};

async function readStatus(page) {
    const heading = await page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4')].map(e => e.innerText.trim()).find(t => /^Case status:/i.test(t)) ?? null);
    const text = heading ? heading.replace(/^Case status:\s*/i, '').trim() : null;
    return {code: text ? statusCodeFromText(text) : null, text};
}

function positive(name, v, max) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > max) throw new SolvupError(`${name} must be a number between 0 and ${max} (got "${v ?? ''}")`, 'BAD_INPUT');
    return String(n);
}

export async function dispatchAuspost(page, client, caseId, input = {}) {
    const id = String(caseId).trim();
    if (!/^\d{6,10}$/.test(id)) throw new SolvupError(`Invalid Solvup case id: ${caseId}`, 'BAD_INPUT');
    const dims = {
        length: positive('Length (cm)', input.length, 200),
        width: positive('Width (cm)', input.width, 200),
        height: positive('Height (cm)', input.height, 200),
        weight: positive('Weight (kg)', input.weight, 30),
    };
    const area = PICKUP_AREAS[String(input.pickupArea ?? AUSPOST_DEFAULTS.pickupArea).trim().toLowerCase()];
    if (!area) throw new SolvupError(`Pickup area must be Front, Back or Others (got "${input.pickupArea}")`, 'BAD_INPUT');
    if (area === 'Others' && !String(input.pickupAreaOther ?? '').trim()) throw new SolvupError('Describe the pickup area when it is "Others"', 'BAD_INPUT');

    step('Open case');
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const before = await readStatus(page);
    if (before.code === 9) return {id, to: 9, changed: false, channel: 'already'};
    if (before.code !== 34) throw new SolvupError(`Solvup: case ${id} is at ${before.text ?? 'unknown'}; dispatch needs 34 Ready for dispatch from repairer`, 'NOT_AVAILABLE');

    step('Choose Automated Courier Booking');
    const select = page.locator('#courier-selector select');
    if (!(await select.count())) throw new SolvupError(`Solvup: case ${id} has no courier selector`, 'NOT_AVAILABLE');
    const options = await select.locator('option').evaluateAll(os => os.map(o => ({value: o.value, text: o.textContent.trim()})));
    const auto = options.find(o => /automated courier booking/i.test(o.text));
    if (!auto) throw new SolvupError(`Solvup: case ${id} does not offer Automated Courier Booking (couriers: ${options.filter(o => o.value).map(o => o.text).join(', ') || 'none'})`, 'NOT_AVAILABLE');
    await select.selectOption(auto.value);

    const dialog = page.locator('.ui-dialog').filter({has: page.locator('#api-change-status-form')});
    await dialog.waitFor({state: 'visible', timeout: 15000}).catch(() => {
        throw new SolvupError(`Solvup: the Courier booking window did not open on case ${id}`, 'UNEXPECTED_PAGE');
    });

    step('Fill booking');
    const form = dialog.locator('#api-change-status-form');
    await form.locator('#RequestShipmentAnythingsLength').fill(dims.length);
    await form.locator('#RequestShipmentAnythingsWidth').fill(dims.width);
    await form.locator('#RequestShipmentAnythingsHeight').fill(dims.height);
    await form.locator('#RequestShipmentAnythingsWeight').fill(dims.weight);
    if (input.goodsValue != null && String(input.goodsValue).trim() !== '') {
        await form.locator('#RequestShipmentGeneralGoodsValue').fill(positive('Value of goods', input.goodsValue, 100000));
    }
    if (input.instructions) await form.locator('#RequestShipmentInstructions').fill(String(input.instructions));
    await form.locator('#RequestShipmentGeneralPickupName').fill(String(input.pickupName || AUSPOST_DEFAULTS.pickupName));
    await form.locator('#RequestShipmentGeneralBookingName').fill(String(input.bookingName || AUSPOST_DEFAULTS.bookingName));
    await form.locator('#RequestShipmentGeneralPickupArea').selectOption(area);
    if (area === 'Others') await form.locator('#RequestShipmentGeneralOtherTextArea').fill(String(input.pickupAreaOther).trim());

    if (input.dryRun) {
        // 演练：填好不提交，截图给人看；关掉窗口、下拉清空（门户 Cancel 的做法）
        const shot = await dialog.screenshot().catch(() => null);
        const filled = await form.evaluate(f => Object.fromEntries([...f.querySelectorAll('input[type=text],select')].map(e => [e.id, e.value])));
        await dialog.locator('.ui-dialog-buttonpane button').filter({hasText: /Cancel/}).first().click().catch(() => {});
        return {id, dryRun: true, changed: false, filled, screenshot: shot ? `data:image/png;base64,${shot.toString('base64')}` : null};
    }

    step('Confirm booking');
    const confirm = dialog.locator('.ui-dialog-buttonpane button').filter({hasText: /^\s*Confirm\s*$/});
    if (!(await confirm.count())) throw new SolvupError(`Solvup: no Confirm button in the Courier booking window on case ${id}`, 'UNEXPECTED_PAGE');
    const booked = page.waitForResponse(r => /\/request_shipments\/saveAPIBooking/.test(r.url()) && r.request().method() === 'POST', {timeout: 150000});
    await confirm.first().click();
    const res = await booked.catch(() => null);
    if (!res) {
        // 门户自己的话："Booking may still have taken place"：别重试，让人去门户看
        const msg = (await dialog.locator('#booking-completed-message').innerText().catch(() => '')).trim();
        throw new SolvupError(`Solvup: no answer from the courier booking on case ${id}${msg ? ` (${msg})` : ''}. A booking may still have been made: check the case in the portal before trying again.`, 'BOOKING_UNKNOWN');
    }
    const result = await res.json().catch(() => null);
    if (!result || typeof result !== 'object' || !Object.keys(result).length) {
        throw new SolvupError(`Solvup: empty answer from the courier booking on case ${id} (HTTP ${res.status()}). Check in the portal whether a booking was made before trying again.`, 'BOOKING_UNKNOWN');
    }
    const messages = Array.isArray(result.messages) ? result.messages.join('. ') : '';
    if (result.error) throw new SolvupError(`Solvup courier booking failed on case ${id}: ${messages || 'no message'} (no booking made)`, 'BOOKING_FAILED');

    const shipmentId = Number(result.shipmentId) > 0 ? Number(result.shipmentId) : null;
    const booking = {
        messages: messages || null,
        courierName: result.courierName ?? null,
        shipmentId,
        labelUrl: shipmentId ? `${SOLVUP_BASE}/pdf/render_courier_label/${shipmentId}` : null,
        manifestUrl: shipmentId ? `${SOLVUP_BASE}/pdf/render_courier_manifest/${shipmentId}` : null,
    };

    step('Check status');
    await page.waitForTimeout(6000); // 门户成功后 5 秒自己刷新
    await client.open(page, `${SOLVUP_BASE}/requests/view/${id}`);
    const after = await readStatus(page);
    if (after.code !== 9) {
        throw new SolvupError(`Solvup: courier booked on case ${id} (${booking.messages ?? 'ok'}${shipmentId ? `, shipment ${shipmentId}` : ''}) but the case is at ${after.text ?? 'unknown'}, not Sending to store. Do not book again: check the portal.`, 'PARTIAL');
    }
    return {id, to: 9, changed: true, channel: 'portal', ...dims, pickupArea: area, booking};
}
