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
  portableLanes,
  materializeLanes,
  shortestLane,
  setRadioLane,
  moveRadioItemNear,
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

test('不在隊的依清單順序寫成列點，有備註才加括號，純數字車號補「車」', async () => {
  const { radioAwayLines } = await import('../radioInventory.ts');
  const items: RadioItem[] = [
    { id: 'p', category: 'portable', code: '手 03', plate: '', status: 'lent', note: '' },
    { id: 'a', category: 'vehicle', code: '11', plate: 'AAA-1111', status: 'in', note: '' },
    { id: 'b', category: 'vehicle', code: '92', plate: 'BZG-8605', status: 'out', note: '14:20 救護' },
    { id: 'c', category: 'vehicle', code: '13 車', plate: 'XXX-0000', status: 'lent', note: '送修' },
    { id: 'f', category: 'fixed', code: '救護台', plate: '', status: 'lent', note: '' },
  ];
  assert.deepEqual(radioAwayLines(items), ['92 車出勤（14:20 救護）', '13 車外借（送修）', '手 03外借', '救護台外借']);
});

test('車輛改狀態會帶動隨車的手提台，並各記一筆紀錄', async () => {
  const items: RadioItem[] = [
    item('v', 'vehicle'),
    { ...item('a', 'portable'), linkedVehicleId: 'v' },
    { ...item('b', 'portable'), linkedVehicleId: 'v' },
    item('c', 'portable'),
  ];
  const out = setRadioStatus(items, 'v', 'out', 9);
  assert.deepEqual(out.items.map(i => i.status), ['out', 'out', 'out', 'in']);
  assert.deepEqual(out.entries.map(e => e.itemId), ['v', 'a', 'b']);
  // 手提台單獨改回在隊，不影響車
  const back = setRadioStatus(out.items, 'b', 'in', 10);
  assert.deepEqual(back.items.map(i => i.status), ['out', 'out', 'in', 'in']);
  // 車回隊，已在隊的手提台不重複記錄
  const home = setRadioStatus(back.items, 'v', 'in', 11);
  assert.deepEqual(home.items.map(i => i.status), ['in', 'in', 'in', 'in']);
  assert.deepEqual(home.entries.map(e => e.itemId), ['v', 'a']);
});

test('隨車且同狀態的手提台併入車輛那一點，狀態不同的另列', async () => {
  const { radioAwayLines } = await import('../radioInventory.ts');
  const items: RadioItem[] = [
    { ...item('v', 'vehicle', 'out'), code: '92', note: '救護' },
    { ...item('a', 'portable', 'out'), code: '91A', linkedVehicleId: 'v' },
    { ...item('b', 'portable', 'out'), code: '91B', linkedVehicleId: 'v', note: '換電池' },
    { ...item('c', 'portable', 'lent'), code: '91C', linkedVehicleId: 'v' },
  ];
  assert.deepEqual(radioAwayLines(items), ['92 車出勤（救護），手提台 91A、91B（換電池） 隨車', '91C外借']);
});

test('刪除車輛時，隨它的手提台改成不隨車', async () => {
  const { removeRadioItem, setLinkedVehicle } = await import('../radioInventory.ts');
  const items: RadioItem[] = [item('v', 'vehicle'), { ...item('a', 'portable'), linkedVehicleId: 'v' }];
  const after = removeRadioItem(items, 'v');
  assert.deepEqual(after, [item('a', 'portable')]);
  assert.equal(setLinkedVehicle(after, 'a', 'x')[0].linkedVehicleId, 'x');
  assert.equal('linkedVehicleId' in setLinkedVehicle(items, 'a', null)[1], false);
});

test('拖到某一欄的空白處，移到該類別最後並改類別', async () => {
  const { moveRadioItemToCategory } = await import('../radioInventory.ts');
  const items = [item('a', 'vehicle'), item('b', 'portable'), item('c', 'fixed')];
  const moved = moveRadioItemToCategory(items, 'a', 'fixed');
  assert.deepEqual(moved.map(i => `${i.id}:${i.category}`), ['b:portable', 'c:fixed', 'a:fixed']);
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

test('手提台分欄：舊資料依順序由上往下平均分五欄', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, category: 'portable' as const, code: `P${i}`, plate: '', status: 'in' as const, note: '' }));
  const lanes = portableLanes(items);
  assert.deepEqual(items.map(item => lanes.get(item.id)), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  const fixed = materializeLanes(items);
  assert.deepEqual(fixed.map(item => item.lane), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(materializeLanes(fixed), fixed);
});

test('手提台分欄：已存欄位不變，沒欄位的放最短欄，正規化保留合法欄位', () => {
  const base = { category: 'portable' as const, code: '', plate: '', status: 'in' as const, note: '' };
  const items = [
    { ...base, id: 'a', lane: 0 }, { ...base, id: 'b', lane: 0 }, { ...base, id: 'c', lane: 1 },
    { ...base, id: 'd', lane: 2 }, { ...base, id: 'e' },
  ];
  assert.equal(portableLanes(items).get('e'), 3);
  assert.equal(shortestLane(items, 3), 1);
  assert.equal(setRadioLane(items, 'e', 9).find(i => i.id === 'e')!.lane, 4);
  const normalized = normalizeRadioItems([{ ...base, id: 'x', lane: 2 }, { ...base, id: 'y', lane: 7 }]);
  assert.equal(normalized[0].lane, 2);
  assert.equal('lane' in normalized[1], false);
});

test('跨欄拖到某台上：依位置排在前或後，並改成目標類別', () => {
  const base = { plate: '', status: 'in' as const, note: '' };
  const items = [
    { ...base, id: 'v', category: 'vehicle' as const, code: '13' },
    { ...base, id: 'a', category: 'portable' as const, code: 'A' },
    { ...base, id: 'b', category: 'portable' as const, code: 'B' },
  ];
  assert.deepEqual(moveRadioItemNear(items, 'v', 'b', false).map(i => i.id), ['a', 'v', 'b']);
  assert.deepEqual(moveRadioItemNear(items, 'v', 'b', true).map(i => i.id), ['a', 'b', 'v']);
  assert.equal(moveRadioItemNear(items, 'v', 'a', false)[0].category, 'portable');
});
