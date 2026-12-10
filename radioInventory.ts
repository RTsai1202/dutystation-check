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

export const PORTABLE_LANES = 5;
const isLane = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < PORTABLE_LANES;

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
      if (item.category === 'portable' && typeof item.linkedVehicleId === 'string' && item.linkedVehicleId) {
        normalized.linkedVehicleId = item.linkedVehicleId;
      }
      if (item.category === 'portable' && isLane(item.lane)) normalized.lane = item.lane;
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

// 改狀態；車輛會帶動隨車的手提台一起改
export const setRadioStatus = (items: RadioItem[], id: string, status: RadioStatus, now: number = Date.now()) => {
  const target = items.find(item => item.id === id);
  if (!target || target.status === status) return { items, entries: [] as RadioLogEntry[] };
  const followers = target.category === 'vehicle'
    ? items.filter(item => item.category === 'portable' && item.linkedVehicleId === id && item.status !== status)
    : [];
  const changedIds = new Set([id, ...followers.map(item => item.id)]);
  return {
    items: items.map(item => changedIds.has(item.id) ? { ...item, status } : item),
    entries: [target, ...followers].map((item, i) => makeLogEntry(item, status, now, i)),
  };
};

// 刪除；刪掉車輛時，隨它的手提台改成不隨車
export const removeRadioItem = (items: RadioItem[], id: string): RadioItem[] =>
  items
    .filter(item => item.id !== id)
    .map(item => {
      if (item.linkedVehicleId !== id) return item;
      const { linkedVehicleId, ...rest } = item;
      return rest;
    });

export const setLinkedVehicle = (items: RadioItem[], id: string, vehicleId: string | null): RadioItem[] =>
  items.map(item => {
    if (item.id !== id) return item;
    if (vehicleId) return { ...item, linkedVehicleId: vehicleId };
    const { linkedVehicleId, ...rest } = item;
    return rest;
  });

// 全部恢復在隊並清空備註；紀錄只記狀態有變的
export const resetAllInStation = (items: RadioItem[], now: number = Date.now()) => {
  const entries = items
    .filter(item => item.status !== 'in')
    .map((item, i) => makeLogEntry(item, 'in', now, i));
  return { items: items.map(item => ({ ...item, status: 'in' as RadioStatus, note: '' })), entries };
};

// 純數字的車輛代號補上「車」，例如 92 → 92 車
export const radioDisplayName = (item: RadioItem) => {
  const code = item.code.trim();
  if (!code) return radioCategoryLabel(item.category);
  return item.category === 'vehicle' && /^\d+$/.test(code) ? `${code} 車` : code;
};

const withNote = (text: string, note: string) => note.trim() ? `${text}（${note.trim()}）` : text;

// 不在隊的無線電寫成工作紀錄的列點內容。
// 隨車且跟車同狀態的手提台併入車輛那一點：「92 車出勤（救護），手提台 91A、91B 隨車」
export const radioAwayLines = (items: RadioItem[]): string[] => {
  const vehicles = items.filter(item => item.category === 'vehicle');
  const merged = new Set<string>();
  const lines: string[] = [];

  vehicles.filter(v => v.status !== 'in').forEach(vehicle => {
    const followers = items.filter(item =>
      item.category === 'portable' && item.linkedVehicleId === vehicle.id && item.status === vehicle.status);
    followers.forEach(item => merged.add(item.id));
    const followText = followers.length
      ? `，手提台 ${followers.map(item => withNote(radioDisplayName(item), item.note)).join('、')} 隨車`
      : '';
    lines.push(`${withNote(`${radioDisplayName(vehicle)}${radioStatusLabel(vehicle.status)}`, vehicle.note)}${followText}`);
  });

  items
    .filter(item => item.category !== 'vehicle' && item.status !== 'in' && !merged.has(item.id))
    .sort((a, b) => (a.category === b.category ? 0 : a.category === 'portable' ? -1 : 1))
    .forEach(item => lines.push(withNote(`${radioDisplayName(item)}${radioStatusLabel(item.status)}`, item.note)));

  return lines;
};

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

// 跨欄拖到某台上：依放下的位置排在它前面或後面，並改成它的類別
export const moveRadioItemNear = (items: RadioItem[], activeId: string, overId: string, after: boolean): RadioItem[] => {
  if (activeId === overId) return items;
  const moved = items.find(item => item.id === activeId);
  const target = items.find(item => item.id === overId);
  if (!moved || !target) return items;
  const rest = items.filter(item => item.id !== activeId);
  const index = rest.findIndex(item => item.id === overId) + (after ? 1 : 0);
  const next = [...rest];
  next.splice(index, 0, { ...moved, category: target.category });
  return next;
};

// 拖到某一欄的空白處：移到該類別最後
export const moveRadioItemToCategory = (items: RadioItem[], id: string, category: RadioCategory): RadioItem[] => {
  const target = items.find(item => item.id === id);
  if (!target) return items;
  const rest = items.filter(item => item.id !== id);
  return insertRadioItem(rest, { ...target, category });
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

// 手提台分欄：有存欄位的照存的；舊資料全部沒有時，依原順序由上往下平均分五欄；
// 只有部分沒有時（例如舊版新增的），放到當下最短的一欄
export const portableLanes = (items: RadioItem[]): Map<string, number> => {
  const portables = items.filter(item => item.category === 'portable');
  const lanes = new Map<string, number>();
  if (portables.every(item => !isLane(item.lane))) {
    const perLane = Math.max(1, Math.ceil(portables.length / PORTABLE_LANES));
    portables.forEach((item, i) => lanes.set(item.id, Math.min(PORTABLE_LANES - 1, Math.floor(i / perLane))));
    return lanes;
  }
  const sizes = Array(PORTABLE_LANES).fill(0);
  portables.forEach(item => {
    if (isLane(item.lane)) { lanes.set(item.id, item.lane); sizes[item.lane] += 1; }
  });
  portables.forEach(item => {
    if (lanes.has(item.id)) return;
    const lane = sizes.indexOf(Math.min(...sizes));
    lanes.set(item.id, lane);
    sizes[lane] += 1;
  });
  return lanes;
};

// 把算出來的欄位寫進每台手提台，之後新增、刪除才不會讓其他台換欄
export const materializeLanes = (items: RadioItem[]): RadioItem[] => {
  if (items.every(item => item.category !== 'portable' || isLane(item.lane))) return items;
  const lanes = portableLanes(items);
  return items.map(item => item.category === 'portable' && !isLane(item.lane) ? { ...item, lane: lanes.get(item.id) } : item);
};

export const shortestLane = (items: RadioItem[], laneCount: number = PORTABLE_LANES): number => {
  const sizes = Array(laneCount).fill(0);
  portableLanes(items).forEach(lane => { sizes[Math.min(lane, laneCount - 1)] += 1; });
  return sizes.indexOf(Math.min(...sizes));
};

export const setRadioLane = (items: RadioItem[], id: string, lane: number): RadioItem[] =>
  items.map(item => item.id === id && item.category === 'portable'
    ? { ...item, lane: Math.max(0, Math.min(PORTABLE_LANES - 1, lane)) }
    : item);
