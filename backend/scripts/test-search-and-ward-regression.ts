import assert from 'node:assert/strict';
import { matchWard, resolveWardId } from '../src/utils/ward.util.js';
import { parseVietnameseMoney } from '../src/search/vn-extract.util.js';

const exact = { min: 3_500_000, max: 3_500_000 };
for (const query of ['phòng 3tr5', 'phong 3500000', 'chung cư mini 3tr5', 'phòng 3 triệu rưỡi']) {
  assert.deepEqual(parseVietnameseMoney(query, true), exact, query);
}
assert.deepEqual(parseVietnameseMoney('phòng dưới 3tr5', true), { min: null, max: 3_500_000 });
assert.deepEqual(parseVietnameseMoney('phòng ngân sách 3tr5', true), { min: null, max: 3_500_000 });
assert.deepEqual(parseVietnameseMoney('ở ghép hơn 2 triệu'), { min: 2_000_000, max: null, minExclusive: true });
assert.deepEqual(parseVietnameseMoney('ở ghép 2 triệu'), { min: null, max: 2_000_000 });

const wards = [
  { ward_id: 1, ward_name: 'Phường Ngọc Hà' },
  { ward_id: 2, ward_name: 'Phường Kim Liên' },
  { ward_id: 3, ward_name: 'Phường Liên' },
  { ward_id: 4, ward_name: 'Phường Đống Đa' },
];
const address = 'Ngõ 46C Phố Phạm Ngọc Thạch tổ dân phố 3 kim liên hà nội';
assert.equal(matchWard(wards, 'Tổ dân phố 3', address)?.ward_id, 2);
assert.equal(matchWard(wards, ` | Ngõ 46C Phố Phạm Ngọc Thạch | ${address}`)?.ward_id, 2);
assert.equal(matchWard(wards, ` | Kim Liên, Đống Đa, Hà Nội | ${address}`)?.ward_id, 2);
assert.equal(matchWard(wards, 'Tổ dân phố 3'), undefined);

if (process.argv.includes('--database')) {
  const id = await resolveWardId('Tổ dân phố 3', address);
  assert.ok(id, 'The database must resolve the submitted address');
  assert.equal(id, await resolveWardId('Kim Liên'));
  console.log(`Real ward ID: ${id}`);
}
console.log('Search price and address regressions passed');
