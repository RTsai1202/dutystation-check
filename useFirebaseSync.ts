import { useEffect, useRef, useState, useCallback } from 'react';
import { ref, onValue, set, get, update } from 'firebase/database';
import { database } from './firebase';
import { deriveWorkRecordsInitialized } from './workRecordInitialization';
import {
    TaskItem,
    ShiftSection,
    StatusConfig,
    HandoverItem,
    TrashedItem,
    WorkRecord,
    WorkRecordGroup,
    DutyLogConfig,
    RadioItem,
    RadioLogEntry,
} from './types';
import { normalizeRadioItems, normalizeRadioLog } from './radioInventory';

// 資料庫路徑定義
const DB_PATH = 'dutystation';

export interface FirebaseData {
    basicTasks: TaskItem[];
    shiftSections: ShiftSection[];
    statusConfigs: StatusConfig[];
    checkedItems: Record<string, boolean>;
    handoverItems: HandoverItem[];
    workRecords: WorkRecord[];
    workRecordGroups: WorkRecordGroup[];
    workRecordsInitialized: boolean;
    trashedItems: TrashedItem[];
    dutyLogConfig?: Partial<DutyLogConfig>;
    radioItems: RadioItem[];
    radioLog: RadioLogEntry[];
}

interface UseFirebaseSyncResult {
    data: FirebaseData | null;
    isLoading: boolean;
    error: string | null;
    saveConfig: (basic: TaskItem[], shifts: ShiftSection[], statuses: StatusConfig[]) => void;
    saveState: (checked: Record<string, boolean>, handover: HandoverItem[]) => void;
    saveWorkRecords: (records: WorkRecord[]) => void;
    saveWorkRecordGroups: (groups: WorkRecordGroup[]) => void;
    saveTrash: (items: TrashedItem[]) => void;
    saveDutyLogConfig: (config: DutyLogConfig) => void;
    saveRadioInventory: (items: RadioItem[], log: RadioLogEntry[]) => void;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function parseFirebaseSnapshot(val: any): FirebaseData {
    const now = Date.now();
    const rawTrash: TrashedItem[] = val?.trash || [];
    const workRecords: WorkRecord[] = Array.isArray(val?.workRecords) ? val.workRecords : [];
    const workRecordGroups: WorkRecordGroup[] = Array.isArray(val?.workRecordGroups) ? val.workRecordGroups : [];

    return {
        basicTasks: val?.config?.basic || [],
        shiftSections: val?.config?.shifts || [],
        statusConfigs: val?.config?.statuses || [],
        checkedItems: val?.state?.checkedItems || {},
        handoverItems: val?.state?.handoverItems || [],
        workRecords,
        workRecordGroups,
        workRecordsInitialized: deriveWorkRecordsInitialized(
            val?.workRecordsInitialized === true,
            workRecords,
            workRecordGroups,
        ),
        dutyLogConfig: val?.dutyLogConfig || val?.config?.dutyLog,
        radioItems: normalizeRadioItems(val?.radioInventory?.items),
        radioLog: normalizeRadioLog(val?.radioInventory?.log, now),
        trashedItems: Array.isArray(rawTrash)
            ? rawTrash.filter(item => item && (now - item.trashedAt) < THIRTY_DAYS_MS)
            : [],
    };
}

// 讀取被規則拒絕（登入的不是分隊 Google 帳號）時的錯誤代碼，App 會顯示說明並登出。
export const PERMISSION_DENIED = 'PERMISSION_DENIED';

const isPermissionDenied = (err: unknown): boolean => {
    const e = err as { code?: string; message?: string } | null;
    return `${e?.code ?? ''} ${e?.message ?? ''}`.toLowerCase().includes('permission');
};

// uid：目前登入的 Google 使用者。null（未登入）時不讀任何資料；換人登入時重新讀取。
export function useFirebaseSync(uid: string | null): UseFirebaseSyncResult {
    const [data, setData] = useState<FirebaseData | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // 記錄最後一次本地寫入的時間，用來忽略寫入後立即觸發的 onValue
    const lastWriteTime = useRef(0);
    const WRITE_DEBOUNCE_MS = 2000; // 寫入後 2 秒內的回呼忽略

    useEffect(() => {
        let cancelled = false;
        let unsub: (() => void) | null = null;
        setData(null);
        setError(null);
        setIsLoading(true);
        // 第零步：還沒登入就不讀資料（登入畫面之前不讀任何東西）
        if (!uid) {
            return;
        }

        const start = async () => {

            const rootRef = ref(database, DB_PATH);

            // 第一步：用 get() 一次性讀取，確保首次載入可靠
            get(rootRef).then((snapshot) => {
                if (cancelled) return;
                const val = snapshot.val();
                setData(parseFirebaseSnapshot(val));
                setIsLoading(false);
            }).catch((err) => {
                console.error('Firebase 首次讀取失敗:', err);
                if (cancelled) return;
                setError(isPermissionDenied(err) ? PERMISSION_DENIED : '連線失敗');
                setIsLoading(false);
            });

            // 第二步：設定 onValue 監聽，用於其他裝置的即時同步
            unsub = onValue(rootRef, (snapshot) => {
                // 如果是剛剛本地寫入觸發的回呼，忽略它
                const timeSinceWrite = Date.now() - lastWriteTime.current;
                if (timeSinceWrite < WRITE_DEBOUNCE_MS) {
                    return;
                }
                const val = snapshot.val();
                setData(parseFirebaseSnapshot(val));
            }, (err) => {
                console.error('Firebase 監聽錯誤:', err);
            });
        };

        start();

        return () => {
            cancelled = true;
            if (unsub) unsub();
        };
    }, [uid]);

    const markWrite = () => {
        lastWriteTime.current = Date.now();
    };

    // Firebase 不接受 undefined 值，需要轉成 null
    const sanitize = (obj: any): any => {
        if (obj === undefined) return null;
        if (obj === null || typeof obj !== 'object') return obj;
        if (Array.isArray(obj)) return obj.map(sanitize);
        const result: any = {};
        for (const [key, value] of Object.entries(obj)) {
            result[key] = sanitize(value);
        }
        return result;
    };

    const saveConfig = useCallback((basic: TaskItem[], shifts: ShiftSection[], statuses: StatusConfig[]) => {
        markWrite();
        set(ref(database, `${DB_PATH}/config`), sanitize({ basic, shifts, statuses }));
    }, []);

    const saveState = useCallback((checked: Record<string, boolean>, handover: HandoverItem[]) => {
        markWrite();
        set(ref(database, `${DB_PATH}/state`), sanitize({ checkedItems: checked, handoverItems: handover }));
    }, []);

    const saveWorkRecords = useCallback((records: WorkRecord[]) => {
        markWrite();
        update(ref(database, DB_PATH), {
            workRecords: sanitize(records),
            workRecordsInitialized: true,
        });
    }, []);

    const saveWorkRecordGroups = useCallback((groups: WorkRecordGroup[]) => {
        markWrite();
        set(ref(database, `${DB_PATH}/workRecordGroups`), sanitize(groups));
    }, []);

    const saveTrash = useCallback((items: TrashedItem[]) => {
        markWrite();
        set(ref(database, `${DB_PATH}/trash`), sanitize(items));
    }, []);

    const saveDutyLogConfig = useCallback((config: DutyLogConfig) => {
        markWrite();
        set(ref(database, `${DB_PATH}/dutyLogConfig`), sanitize(config));
    }, []);

    const saveRadioInventory = useCallback((items: RadioItem[], log: RadioLogEntry[]) => {
        markWrite();
        set(ref(database, `${DB_PATH}/radioInventory`), sanitize({ items, log }));
    }, []);

    return {
        data,
        isLoading,
        error,
        saveConfig,
        saveState,
        saveWorkRecords,
        saveWorkRecordGroups,
        saveTrash,
        saveDutyLogConfig,
        saveRadioInventory,
    };
}
