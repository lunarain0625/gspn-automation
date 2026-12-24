// node --test src/tests/customer.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {pickCustomer, planCustomer, wantedCustomer} from '../automation/utils/customer.js';

const want = wantedCustomer({customer: {email: 'A@x.com', address: '1  High St', suburb: 'Kew', state: 'Vic', postCode: '3101'}});
const none = {email: '', address: '', suburb: '', postCode: '', state: ''};

test('fills what GSPN has empty', () => {
    assert.deepEqual(planCustomer({...none, address: '1 high st', suburb: 'KEW', postCode: '3101', state: 'VIC'}, want), {fill: [{field: 'email', value: 'A@x.com'}], different: []});
    assert.equal(planCustomer(none, want).fill.length, 5);
});
test('reports a different value and leaves the whole address alone', () => {
    const p = planCustomer({...none, email: 'b@x.com', suburb: 'Carlton'}, want);
    assert.deepEqual(p.fill, []);
    assert.deepEqual(p.different.map((d) => [d.field, d.gspn]), [['email', 'b@x.com'], ['suburb', 'Carlton']]);
});
test('overwrites only the confirmed group', () => {
    const p = planCustomer({...none, email: 'b@x.com', suburb: 'Carlton'}, want, ['email']);
    assert.deepEqual(p.fill, [{field: 'email', value: 'A@x.com'}]);
    assert.deepEqual(p.different.map((d) => d.field), ['suburb']);
});
test('never blanks GSPN; an email in the address box is not an address', () => {
    const w = wantedCustomer({customer: {email: null, address: 'x@y.com', state: '??'}});
    assert.deepEqual(planCustomer({...none, email: 'b@x.com', address: '5 Low St', state: 'NSW'}, w, ['email', 'address']), {fill: [], different: []});
});
test('same name: the matching email wins, else the first', () => {
    const list = [{bp: '1', email: ''}, {bp: '2', email: 'a@X.com'}];
    assert.equal(pickCustomer(list, 'A@x.com').bp, '2');
    assert.equal(pickCustomer(list, 'z@x.com').bp, '1');
    assert.equal(pickCustomer(list, null).bp, '1');
});
