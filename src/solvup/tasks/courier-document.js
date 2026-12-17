/**
 * 下载 Solvup 约的快递面单 / manifest（PDF）：/pdf/render_courier_label/<shipmentId>、/pdf/render_courier_manifest/<shipmentId>。
 * 要门户登录态：直接用浏览器会话拉文件，拉回登录页才开页面重登（client.fetchFile）。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

const PATHS = {label: 'render_courier_label', manifest: 'render_courier_manifest'};

export async function getCourierDocument(page, client, shipmentId, kind) {
    const id = String(shipmentId).trim();
    if (!/^\d{1,12}$/.test(id)) throw new SolvupError(`Invalid shipment id: ${shipmentId}`, 'BAD_INPUT');
    if (!PATHS[kind]) throw new SolvupError(`Unknown document "${kind}" (label or manifest)`, 'BAD_INPUT');

    step(`Download ${kind}`);
    const {res, type, body} = await client.fetchFile(page, `${SOLVUP_BASE}/pdf/${PATHS[kind]}/${id}`);
    if (!res.ok() || type !== 'application/pdf' || body.subarray(0, 5).toString() !== '%PDF-') {
        throw new SolvupError(`Solvup: ${kind} for shipment ${id} is not a PDF (HTTP ${res.status()}, ${type || 'no type'}, ${body.length} bytes)`, res.status() === 404 ? 'NOT_FOUND' : 'UNEXPECTED_PAGE');
    }
    return {kind, shipmentId: Number(id), contentType: type, data: body};
}
