import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendRadioLog,
  applyRadioCounts,
  countRadios,
  insertRadioItem,
  moveRadioItem,
  normalizeRadioItems,
  resetAllInStation,
  RADIO_LOG_RETENTION_MS,
  setRadioStatus,
} from '../radioInventory.ts';
import type { RadioItem } from '../types.ts';

const item = (id: string, category: RadioItem['category'], status: RadioItem['status'] = 'in'): RadioItem => ({
  id, category, code: id, plate: '', status, note: '',
});

const baseCounts = { vehicleRadio: 9, fixedRadio: 9, portableRadio: 9, vehicle: 4, motorcycle: 1, satellitePhone: 1, tablet: 2 };

test('在隊數只算狀態為在隊', () => {
  const counts = countRadios([item('a', 'vehicle'), item('b', 'vehicle', 'out'), item('c', 'portable', 'lent')]);
  assert.deepEqual(counts.vehicle, { inStation: 1, total: 2 });
  assert.deepEqual(counts.portable, { inStation: 0, total: 1 });
  assert.deepEqual(counts.fixed, { inStation: 0, total: 0 });
});

test('有清單的類別以在隊數為準，沒清單的維持手填', () => {
  const result = applyRadioCounts(baseCounts, [item('a', 'vehicle'), item('b', 'vehicle', 'out'), item('c', 'portable', 'lent')]);
  assert.equal(result.vehicleRadio, 1);
  assert.equal(result.portableRadio, 0);
  assert.equal(result.fixedRadio, 9);
  assert.equal(result.tablet, 2);
});

test('改狀態會記錄前後狀態與時間，同狀態不記', () => {
  const items = [item('a', 'vehicle')];
  const changed = setRadioStatus(items, 'a', 'out', 1000);
  assert.equal(changed.items[0].status, 'out');
  assert.equal(changed.entries.length, 1);
  assert.equal(changed.entries[0].from, 'in');
  assert.equal(changed.entries[0].to, 'out');
  assert.equal(changed.entries[0].at, 1000);
  assert.equal(setRadioStatus(changed.items, 'a', 'out', 2000).entries.length, 0);
});

test('一鍵恢復在隊會清空備註，紀錄只記原本不在隊的', () => {
  const result = resetAllInStation([{ ...item('a', 'vehicle'), note: '待加油' }, { ...item('b', 'vehicle', 'out'), note: '救護' }, item('c', 'fixed', 'lent')], 5);
  assert.ok(result.items.every(i => i.status === 'in' && i.note === ''));
  assert.deepEqual(result.entries.map(e => e.itemId), ['b', 'c']);
});

test('拖到其他類別的項目上會改成該類別', () => {
  const items = [item('a', 'vehicle'), item('b', 'vehicle'), item('c', 'portable')];
  const moved = moveRadioItem(items, 'a', 'c');
  assert.deepEqual(moved.map(i => i.id), ['b', 'c', 'a']);
  assert.equal(moved.find(i => i.id === 'a')?.category, 'portable');
  assert.deepEqual(moveRadioItem(items, 'b', 'a').map(i => i.id), ['b', 'a', 'c']);
});

test('新增預設放在同類別最後，可指定插在某台之後', () => {
  const items = [item('a', 'vehicle'), item('c', 'portable'), item('b', 'vehicle')];
  assert.deepEqual(insertRadioItem(items, item('n', 'vehicle')).map(i => i.id), ['a', 'c', 'b', 'n']);
  assert.deepEqual(insertRadioItem(items, item('n', 'vehicle'), 'a').map(i => i.id), ['a', 'n', 'c', 'b']);
  assert.deepEqual(insertRadioItem([], item('n', 'fixed')).map(i => i.id), ['n']);
});

test('紀錄保留 30 天，最新在前', () => {
  const now = RADIO_LOG_RETENTION_MS * 2;
  const old = { id: 'old', at: now - RADIO_LOG_RETENTION_MS - 1, itemId: 'a', category: 'vehicle' as const, code: 'a', from: 'in' as const, to: 'out' as const };
  const fresh = { ...old, id: 'fresh', at: now - 10 };
  const newest = { ...old, id: 'newest', at: now };
  assert.deepEqual(appendRadioLog([old, fresh], [newest], now).map(e => e.id), ['newest', 'fresh']);
});

test('資料庫存成物件或缺欄位時也能讀', () => {
  const items = normalizeRadioItems({ 0: { id: 'a', category: 'vehicle', code: '11 車' }, 1: { id: 'bad', category: 'boat' } });
  assert.deepEqual(items, [{ id: 'a', category: 'vehicle', code: '11 車', plate: '', status: 'in', note: '', radioCount: 1 }]);
});

test('不在隊的依清單順序寫成列點，有備註才加括號', async () => {
  const { radioAwayLines } = await import('../radioInventory.ts');
  const items: RadioItem[] = [
    { id: 'p', category: 'portable', code: '手 03', plate: '', status: 'lent', note: '' },
    { id: 'a', category: 'vehicle', code: '11 車', plate: 'AAA-1111', status: 'in', note: '' },
    { id: 'b', category: 'vehicle', code: '91 車', plate: 'BZG-8605', status: 'out', note: '14:20 救護' },
    { id: 'c', category: 'vehicle', code: '13 車', plate: 'XXX-0000', status: 'lent', note: '送修' },
  ];
  assert.deepEqual(radioAwayLines(items), ['91 車出勤（14:20 救護）', '13 車外借（送修）', '手 03外借']);
});

test('工作紀錄在第四點後接續列出不在隊，再接週一重開機與補充事項', async () => {
  const { buildDutyLogText } = await import('../components/DutyLogModal.tsx');
  const { DEFAULT_DUTY_LOG_CONFIG } = await import('../constants.ts');
  const text = buildDutyLogText({
    templates: DEFAULT_DUTY_LOG_CONFIG.templates,
    fireCount: 0, emsCount: 0, rescueCount: 0, otherCount: 0,
    equipmentCounts: DEFAULT_DUTY_LOG_CONFIG.equipmentCounts,
    radioLines: ['91 車出勤（14:20 救護）', '13 車外借（送修）'],
    supplements: ['補充一'],
    includeMondayReboot: true,
    showMondayRebootOption: true,
  });
  const lines = text.split('\n');
  assert.deepEqual(lines.slice(4), ['五、91 車出勤（14:20 救護）', '六、13 車外借（送修）', '七、重開機派遣電腦。', '八、補充一']);
});

test('車輛在隊才算它的車裝台，一台車可配多台或沒有', async () => {
  const { radioEquipmentOverrides } = await import('../radioInventory.ts');
  const items: RadioItem[] = [
    { ...item('a', 'vehicle'), radioCount: 2 },
    { ...item('b', 'vehicle'), radioCount: 0 },
    { ...item('c', 'vehicle', 'out'), radioCount: 1 },
    item('d', 'vehicle', 'lent'),
    item('p', 'portable'),
  ];
  const overrides = radioEquipmentOverrides(items);
  assert.equal(overrides.vehicle, 2);
  assert.equal(overrides.vehicleRadio, 2);
  assert.equal(overrides.portableRadio, 1);
  assert.equal(overrides.fixedRadio, undefined);
});

test('車輛清單都沒裝無線電時，車裝台帶入 0 而不是回到手填', async () => {
  const { radioEquipmentOverrides } = await import('../radioInventory.ts');
  const overrides = radioEquipmentOverrides([{ ...item('a', 'vehicle'), radioCount: 0 }]);
  assert.equal(overrides.vehicleRadio, 0);
  assert.equal(overrides.vehicle, 1);
});

test('車裝台數量限制在 0 到 9，舊資料沒有數量時算 1', async () => {
  const { clampRadioCount, normalizeRadioItems } = await import('../radioInventory.ts');
  assert.equal(clampRadioCount(-1), 0);
  assert.equal(clampRadioCount(12), 9);
  assert.equal(clampRadioCount('x'), 1);
  assert.equal(normalizeRadioItems([{ id: 'p', category: 'portable', code: '手 01' }])[0].radioCount, undefined);
});
