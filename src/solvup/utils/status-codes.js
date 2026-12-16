/**
 * Solvup 状态码 ↔ 门户上显示的文字（取自门户 Export CSV 的 StatusCode / StatusText，2026-12-17）。
 * 门户详情页只显示文字（"Case status: Repair quoted"），平台用的是码，靠这张表换回去。
 */
export const SOLVUP_STATUS_TEXT = {
    2: 'In store awaiting dispatch to repairer',
    3: 'Sent to repairer',
    4: 'Received by repairer',
    5: 'Repair quoted',
    6: 'Quote refused requote',
    8: 'Resolution accepted',
    9: 'Sending to store from repairer',
    12: 'Complete',
    26: 'Received in store to be rated',
    30: 'Closed, replaced',
    31: 'Closed, refunded',
    32: 'Closed, item returned, without resolution',
    33: 'Closed, repair abandoned',
    34: 'Ready for dispatch from repairer',
    35: 'Closed, case created by mistake',
    36: 'Closed, repaired by repairer in-store',
    37: 'Repair canceled, awaiting pickup',
    88: 'Awaiting Drop Off',
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
const BY_TEXT = new Map(Object.entries(SOLVUP_STATUS_TEXT).map(([code, text]) => [norm(text), Number(code)]));

/** 文字 → 码；认不出返回 null（门户可能用了别的写法，调用方保留原文） */
export function statusCodeFromText(text) {
    return BY_TEXT.get(norm(text)) ?? null;
}
