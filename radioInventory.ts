import type { DutyLogEquipmentCounts, RadioCategory, RadioItem, RadioLogEntry, RadioStatus } from './types';

export const RADIO_CATEGORIES: Array<{ id: RadioCategory; label: string; equipmentKey: keyof DutyLogEquipmentCounts }> = [
  { id: 'vehicle', label: '車輛', equipmentKey: 'vehicleRadio' },
  { id: 'portable', label: '手提台', equipmentKey: 'portableRadio' },
  { id: 'fixed', label: '固定台', equipmentKey: 'fixedRadio' },
];

export const RADIO_STATUSES: Array<{ id: RadioStatus; label: string }> = [
  { id: 'in', label: '在隊' },
  { id: 'out', label: '出勤' },
  { id: 'lent', label: '外借' },
];

export const RADIO_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const RADIO_LOG_MAX_ENTRIES = 300;

const CATEGORY_IDS = new Set<string>(RADIO_CATEGORIES.map(c => c.id));
const STATUS_IDS = new Set<string>(RADIO_STATUSES.map(s => s.id));

export const radioStatusLabel = (status: RadioStatus) => RADIO_STATUSES.find(s => s.id === status)?.label || status;
export const radioCategoryLabel = (category: RadioCategory) => RADIO_CATEGORIES.find(c => c.id === category)?.label || category;

// RTDB 可能把陣列存成物件，統一轉回陣列
const toArray = (raw: unknown): any[] => {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') return Object.values(raw as Record<string, unknown>);
  return [];
};

export const MAX_RADIO_PER_VEHICLE = 9;

export const clampRadioCount = (value: unknown) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(MAX_RADIO_PER_VEHICLE, Math.max(0, Math.floor(n)));
};

// 車輛算它裝了幾台；手提台、固定台一筆就是一台
export const radioCountOf = (item: RadioItem) =>
  item.category === 'vehicle' ? clampRadioCount(item.radioCount ?? 1) : 1;

export const normalizeRadioItems = (raw: unknown): RadioItem[] =>
  toArray(raw)
    .filter(item => item && typeof item.id === 'string' && CATEGORY_IDS.has(item.category))
    .map(item => {
      const normalized: RadioItem = {
        id: item.id,
        category: item.category,
        code: typeof item.code === 'string' ? item.code : '',
        plate: typeof item.plate === 'string' ? item.plate : '',
        status: STATUS_IDS.has(item.status) ? item.status : 'in',
        note: typeof item.note === 'string' ? item.note : '',
      };
      if (item.category === 'vehicle') normalized.radioCount = clampRadioCount(item.radioCount ?? 1);
      return normalized;
    });

export const normalizeRadioLog = (raw: unknown, now: number = Date.now()): RadioLogEntry[] =>
  toArray(raw)
    .filter(entry => entry && typeof entry.at === 'number' && now - entry.at < RADIO_LOG_RETENTION_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, RADIO_LOG_MAX_ENTRIES);

export const appendRadioLog = (log: RadioLogEntry[], entries: RadioLogEntry[], now: number = Date.now()) =>
  normalizeRadioLog([...entries, ...log], now);

export const countRadios = (items: RadioItem[]) => {
  const result = {} as Record<RadioCategory, { inStation: number; total: number }>;
  RADIO_CATEGORIES.forEach(c => { result[c.id] = { inStation: 0, total: 0 }; });
  items.forEach(item => {
    const n = radioCountOf(item);
    result[item.category].total += n;
    if (item.status === 'in') result[item.category].inStation += n;
  });
  return result;
};

export const countVehicles = (items: RadioItem[]) => {
  const vehicles = items.filter(item => item.category === 'vehicle');
  return { inStation: vehicles.filter(item => item.status === 'in').length, total: vehicles.length };
};

// 有清點資料的類別，以在隊數為準；沒建清單的類別維持手填
// 車輛組同時決定「車輛」與「車裝台」：車在隊，它的車裝台才算
export const radioEquipmentOverrides = (items: RadioItem[]): Partial<DutyLogEquipmentCounts> => {
  const counts = countRadios(items);
  const overrides: Partial<DutyLogEquipmentCounts> = {};
  RADIO_CATEGORIES.forEach(c => {
    if (items.some(item => item.category === c.id)) overrides[c.equipmentKey] = counts[c.id].inStation;
  });
  if (items.some(item => item.category === 'vehicle')) overrides.vehicle = countVehicles(items).inStation;
  return overrides;
};

export const applyRadioCounts = (counts: DutyLogEquipmentCounts, items: RadioItem[]): DutyLogEquipmentCounts => ({
  ...counts,
  ...radioEquipmentOverrides(items),
});

const makeLogEntry = (item: RadioItem, to: RadioStatus, at: number, seq: number): RadioLogEntry => ({
  id: `radiolog_${at}_${seq}_${item.id}`,
  at,
  itemId: item.id,
  category: item.category,
  code: item.code,
  from: item.status,
  to,
});

export const setRadioStatus = (items: RadioItem[], id: string, status: RadioStatus, now: number = Date.now()) => {
  const target = items.find(item => item.id === id);
  if (!target || target.status === status) return { items, entries: [] as RadioLogEntry[] };
  return {
    items: items.map(item => item.id === id ? { ...item, status } : item),
    entries: [makeLogEntry(target, status, now, 0)],
  };
};

// 全部恢復在隊並清空備註；紀錄只記狀態有變的
export const resetAllInStation = (items: RadioItem[], now: number = Date.now()) => {
  const entries = items
    .filter(item => item.status !== 'in')
    .map((item, i) => makeLogEntry(item, 'in', now, i));
  return { items: items.map(item => ({ ...item, status: 'in' as RadioStatus, note: '' })), entries };
};

// 不在隊的無線電，依清單順序寫成工作紀錄的列點內容，例如「91 車出勤（14:20 救護）」
export const radioAwayLines = (items: RadioItem[]): string[] =>
  RADIO_CATEGORIES.flatMap(c => items.filter(item => item.category === c.id && item.status !== 'in'))
    .map(item => {
      const note = item.note.trim();
      return `${item.code.trim() || radioCategoryLabel(item.category)}${radioStatusLabel(item.status)}${note ? `（${note}）` : ''}`;
    });

// 拖曳排序；拖到別的類別時改成該類別
export const moveRadioItem = (items: RadioItem[], activeId: string, overId: string): RadioItem[] => {
  if (activeId === overId) return items;
  const from = items.findIndex(item => item.id === activeId);
  const to = items.findIndex(item => item.id === overId);
  if (from < 0 || to < 0) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, { ...moved, category: items[to].category });
  return next;
};

// 新增到某台之後；沒指定就放在該類別最後
export const insertRadioItem = (items: RadioItem[], item: RadioItem, afterId?: string): RadioItem[] => {
  let index = afterId ? items.findIndex(i => i.id === afterId) : -1;
  if (index < 0) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].category === item.category) { index = i; break; }
    }
  }
  const next = [...items];
  next.splice(index + 1, 0, item);
  return next;
};
