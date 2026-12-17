/**
 * 下载 Solvup 约的快递面单 / manifest（PDF）：/pdf/render_courier_label/<shipmentId>、/pdf/render_courier_manifest/<shipmentId>。
 * 要门户登录态：先打开一个页面确认登录（会话过期会自动重登），再用同一个浏览器上下文的 request 拉文件。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

const PATHS = {label: 'render_courier_label', manifest: 'render_courier_manifest'};

export async function getCourierDocument(page, client, shipmentId, kind) {
    const id = String(shipmentId).trim();
    if (!/^\d{1,12}$/.test(id)) throw new SolvupError(`Invalid shipment id: ${shipmentId}`, 'BAD_INPUT');
    if (!PATHS[kind]) throw new SolvupError(`Unknown document "${kind}" (label or manifest)`, 'BAD_INPUT');

    step('Check login');
    await client.open(page, `${SOLVUP_BASE}/requests/lists`);

    step(`Download ${kind}`);
    const res = await page.context().request.get(`${SOLVUP_BASE}/pdf/${PATHS[kind]}/${id}`, {timeout: 60000});
    const type = (res.headers()['content-type'] ?? '').split(';')[0];
    const body = await res.body();
    if (!res.ok() || type !== 'application/pdf' || body.subarray(0, 5).toString() !== '%PDF-') {
        throw new SolvupError(`Solvup: ${kind} for shipment ${id} is not a PDF (HTTP ${res.status()}, ${type || 'no type'}, ${body.length} bytes)`, res.status() === 404 ? 'NOT_FOUND' : 'UNEXPECTED_PAGE');
    }
    return {kind, shipmentId: Number(id), contentType: type, data: body};
}
