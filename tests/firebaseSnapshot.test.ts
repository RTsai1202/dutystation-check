import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFirebaseSnapshot } from '../firebaseSnapshot.ts';

// Realtime Database 不會存空陣列：時段的項目刪光後，讀回來沒有 tasks 欄位
test('時段的項目全部刪光後，讀回來仍是空清單', () => {
  const data = parseFirebaseSnapshot({
    config: { shifts: [{ id: 'shift_0812', title: '早', timeRange: '08-12', colorClass: 'bg-blue-600' }] },
  });
  assert.deepEqual(data.shiftSections[0].tasks, []);
});

test('有項目的時段原樣保留', () => {
  const shift = { id: 'shift_0812', title: '早', timeRange: '08-12', colorClass: 'c', tasks: [{ id: 't1', label: '甲' }] };
  assert.deepEqual(parseFirebaseSnapshot({ config: { shifts: [shift] } }).shiftSections, [shift]);
});

test('時段資料不是清單時當成沒有，畫面沿用預設時段', () => {
  assert.deepEqual(parseFirebaseSnapshot({ config: { shifts: { a: { id: 'shift_0812' } } } }).shiftSections, []);
});
