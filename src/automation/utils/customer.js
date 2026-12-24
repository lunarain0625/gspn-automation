import {normalizeState} from './gspn-helper.js';

/**
 * GSPN 客户资料里的邮箱 / 地址 vs 平台的（2026-12-24）。沿用 GSPN 老客户时，老资料可能缺邮箱 / 地址：
 * - GSPN 空着 → 用平台的补上
 * - 两边都有但不一样 → 不动，报给平台，管理员点 Overwrite 才覆盖
 * 地址按一整组看：街道 / 区 / 邮编 / 州有一格不一样就整组不补，免得拼出一个不存在的地址。
 * 纯函数，测试 src/tests/customer.test.js。
 */
// selector 是客户窗口 Change 表单里的格子
export const FIELDS = [
    {field: 'email', group: 'email', selector: '#EMAIL'},
    {field: 'address', group: 'address', selector: '#STREET1'},
    {field: 'suburb', group: 'address', selector: '#DISTRICT'},
    {field: 'postCode', group: 'address', selector: '#POST_CODE'},
    {field: 'state', group: 'address', selector: '#REGION_CODE'},
];

const STATE_CODES = {
    'Aust Capital Terr': 'ACT', 'New South Wales': 'NSW', 'Northern Territory': 'NT', Queensland: 'QLD',
    'South Australia': 'SA', Tasmania: 'TAS', Victoria: 'VIC', 'Western Australia': 'WA',
};

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

/** 平台的客户资料整理成能跟 GSPN 比的样子：地址栏里填的是邮箱就不要，州换成 GSPN 的代码（不认识的不比） */
export function wantedCustomer(data) {
    const c = data?.customer ?? {};
    const address = clean(c.address);
    return {
        email: clean(c.email),
        address: address.includes('@') ? '' : address,
        suburb: clean(c.suburb),
        postCode: clean(c.postCode),
        state: STATE_CODES[normalizeState(clean(c.state))] ?? '',
    };
}

/**
 * @param current GSPN 上现在的值
 * @param wanted wantedCustomer() 的结果
 * @param overwrite 管理员确认要覆盖的组：'email' / 'address'
 * @returns {{fill: {field, value}[], different: {field, group, gspn, platform}[]}}
 */
export function planCustomer(current, wanted, overwrite = []) {
    const fill = [];
    const different = [];
    for (const group of ['email', 'address']) {
        const fields = FIELDS.filter((f) => f.group === group && wanted[f.field]);
        const conflicts = fields.filter((f) => clean(current[f.field]) && !same(current[f.field], wanted[f.field]));
        if (conflicts.length && !overwrite.includes(group)) {
            different.push(...conflicts.map((f) => ({field: f.field, group, gspn: clean(current[f.field]), platform: wanted[f.field]})));
            continue;
        }
        fill.push(...fields.filter((f) => !same(current[f.field], wanted[f.field])).map((f) => ({field: f.field, value: wanted[f.field]})));
    }
    return {fill, different};
}

/** 同名客户有好几条：邮箱跟平台一致的优先，没有就用第一条。candidates: [{bp, email}] */
export function pickCustomer(candidates, email) {
    return (clean(email) && candidates.find((c) => same(c.email, email))) || candidates[0] || null;
}
