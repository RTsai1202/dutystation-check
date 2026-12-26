// 本機與 Realtime Database 之間的讀寫規則。不依賴 React 與 Firebase，方便用假資料庫測試。
export interface SyncDb {
    set: (path: string, value: unknown) => void;
    update: (path: string, values: Record<string, unknown>) => void;
}

export const WRITE_DEBOUNCE_MS = 2000; // 寫入後 2 秒內的回呼先保留，停手後再套用

// Firebase 不接受 undefined 值，需要轉成 null
export const sanitize = (obj: any): any => {
    if (obj === undefined) return null;
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(sanitize);
    const result: any = {};
    for (const [key, value] of Object.entries(obj)) {
        result[key] = sanitize(value);
    }
    return result;
};

// 資料庫會存成什麼樣子：null、空陣列、空物件不存在；陣列等同以序號為鍵的物件
const stored = (value: any): any => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== 'object') return value;
    const entries = Object.entries(value)
        .map(([key, child]) => [key, stored(child)])
        .filter(([, child]) => child !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
};

const equalStored = (a: any, b: any): boolean => {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => equalStored(a[key], b[key]));
};

export const sameStored = (a: unknown, b: unknown) => equalStored(stored(a), stored(b));

const SECTIONS = [
    'config', 'state', 'workRecords', 'workRecordGroups',
    'workRecordsInitialized', 'trash', 'dutyLogConfig', 'radioInventory',
] as const;

// 路徑一律相對於 dutystation
export function createSyncStore(db: SyncDb, onData: (val: any) => void) {
    let lastWriteTime = 0;
    let latest: any = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // 畫面目前持有的內容：最後一次套用或寫入的值
    let base: Record<string, unknown> = {};
    let hasData = false;

    const clearTimer = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };

    // 和畫面持有的一樣就不重套，自己的寫入不會讓畫面重繪
    const apply = (val: any) => {
        const next = Object.fromEntries(SECTIONS.map(key => [key, val?.[key]]));
        if (hasData && SECTIONS.every(key => sameStored(next[key], base[key]))) return;
        base = next;
        hasData = true;
        onData(val);
    };

    // 剛寫入時先等一下；等滿了套用最後一次收到的快照
    const flush = () => {
        clearTimer();
        const wait = lastWriteTime + WRITE_DEBOUNCE_MS - Date.now();
        if (wait > 0) {
            timer = setTimeout(flush, wait);
            return;
        }
        apply(latest);
    };

    // 和畫面持有的一樣就不寫：收到別台更新後，不會整包寫回去
    const save = (key: string, value: unknown, write: (clean: any) => void) => {
        const clean = sanitize(value);
        if (sameStored(clean, base[key])) return;
        // 要在寫入前記下：寫入當下就會觸發本機回呼
        base[key] = clean;
        lastWriteTime = Date.now();
        write(clean);
    };
    // 只寫有變的子項，別台改的其他子項才不會被蓋掉。perKey 指定的子項再細分到每個鍵
    const childChanges = (key: string, value: Record<string, unknown>, perKey?: string) => {
        const prev: any = base[key];
        const changes: Record<string, unknown> = {};
        const diff = (path: string, before: unknown, after: unknown) => {
            if (!sameStored(before, after)) changes[`${key}/${path}`] = after ?? null;
        };
        save(key, value, clean => Object.keys(clean).forEach(child => {
            if (child !== perKey) return diff(child, prev?.[child], clean[child]);
            Object.keys({ ...prev?.[child], ...clean[child] }).forEach(k =>
                diff(`${child}/${k}`, prev?.[child]?.[k], clean[child]?.[k]));
        }));
        return changes;
    };
    const saveNode = (key: string, value: unknown) => save(key, value, clean => db.set(key, clean));
    const writeChanges = (changes: Record<string, unknown>) => {
        if (Object.keys(changes).length) db.update('', changes);
    };

    return {
        // get() 的首次讀取結果
        load(val: any) {
            apply(val);
        },
        // onValue 的回呼
        receive(val: any) {
            latest = val;
            flush();
        },
        dispose: clearTimer,
        // 整份寫。只寫有變的那一邊時，別台剛好把項目搬到另一邊，那個項目會不見或變成兩份
        saveConfig(basic: unknown, shifts: unknown, statuses: unknown) {
            const next = { basic, shifts, statuses };
            const held: any = base.config;
            if (Object.entries(next).every(([key, value]) => sameStored(value, held?.[key]))) return;
            saveNode('config', next);
        },
        // 清空要直接寫入：別台剛勾、這台還沒收到的，比對不出差異。不給 ids 表示全部清空
        clearChecks(ids?: string[]) {
            if (ids && !ids.length) return;
            const state: any = base.state;
            const left = ids ? { ...state?.checkedItems } : {};
            ids?.forEach(id => delete left[id]);
            base.state = { ...state, checkedItems: left };
            lastWriteTime = Date.now();
            db.update('', ids
                ? Object.fromEntries(ids.map(id => [`state/checkedItems/${id}`, null]))
                : { 'state/checkedItems': null });
        },
        // 交接和垃圾桶一次寫入。分兩次的話，兩台同時完成和還原，資料可能兩邊都不見
        saveBoard(checked: Record<string, boolean>, handover: unknown, trash: unknown) {
            const changes = childChanges('state', { checkedItems: checked, handoverItems: handover }, 'checkedItems');
            save('trash', trash, clean => { changes.trash = clean; });
            writeChanges(changes);
        },
        saveWorkRecords(records: unknown) {
            const clean = sanitize(records);
            if (base.workRecordsInitialized === true && sameStored(clean, base.workRecords)) return;
            base.workRecords = clean;
            base.workRecordsInitialized = true;
            lastWriteTime = Date.now();
            db.update('', { workRecords: clean, workRecordsInitialized: true });
        },
        saveWorkRecordGroups(groups: unknown) {
            saveNode('workRecordGroups', groups);
        },
        saveDutyLogConfig(config: unknown) {
            saveNode('dutyLogConfig', config);
        },
        saveRadioInventory(items: unknown, log: unknown) {
            saveNode('radioInventory', { items, log });
        },
    };
}

export type SyncStore = ReturnType<typeof createSyncStore>;
