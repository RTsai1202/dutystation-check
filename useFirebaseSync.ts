import { useEffect, useRef, useState, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { ref, onValue, set, get, update } from 'firebase/database';
import { database } from './firebase';
import { createSyncStore, SyncStore } from './syncStore';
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
import { FirebaseData, parseFirebaseSnapshot } from './firebaseSnapshot';

export type { FirebaseData };

// 資料庫路徑定義
const DB_PATH = 'dutystation';

interface UseFirebaseSyncResult {
    data: FirebaseData | null;
    isLoading: boolean;
    error: string | null;
    writeFailed: boolean;
    saveConfig: (basic: TaskItem[], shifts: ShiftSection[], statuses: StatusConfig[]) => void;
    saveBoard: (checked: Record<string, boolean>, handover: HandoverItem[], trash: TrashedItem[]) => void;
    clearChecks: (ids?: string[]) => void;
    saveWorkRecords: (records: WorkRecord[]) => void;
    saveWorkRecordGroups: (groups: WorkRecordGroup[]) => void;
    saveDutyLogConfig: (config: DutyLogConfig) => void;
    saveRadioInventory: (items: RadioItem[], log: RadioLogEntry[]) => void;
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
    const [writeFailed, setWriteFailed] = useState(false);

    // 讀寫規則在 syncStore.ts；登入的人換了就重建
    const storeRef = useRef<SyncStore | null>(null);

    useEffect(() => {
        let cancelled = false;
        let unsub: (() => void) | null = null;
        setData(null);
        setError(null);
        setWriteFailed(false);
        setIsLoading(true);
        // 第零步：還沒登入就不讀資料（登入畫面之前不讀任何東西）
        if (!uid) {
            return;
        }

        const start = async () => {

            const rootRef = ref(database, DB_PATH);
            const pathRef = (path: string) => ref(database, path ? `${DB_PATH}/${path}` : DB_PATH);
            // 資料庫拒絕寫入時，畫面會退回原本的內容，要讓使用者知道剛才的修改沒有存進去
            const written = (result: Promise<void>) => {
                result.then(() => false, (err) => {
                    console.error('Firebase 寫入失敗:', err);
                    return true;
                }).then((failed) => { if (!cancelled) setWriteFailed(failed); });
            };
            const store = createSyncStore({
                set: (path, value) => written(set(pathRef(path), value)),
                update: (path, values) => written(update(pathRef(path), values)),
            },
            // 立刻套用到畫面：中間若插進一次打字，會被這份較舊的資料蓋掉
            (val) => flushSync(() => setData(parseFirebaseSnapshot(val))));
            storeRef.current = store;

            // 第一步：用 get() 一次性讀取，確保首次載入可靠
            get(rootRef).then((snapshot) => {
                if (cancelled) return;
                store.load(snapshot.val());
                setIsLoading(false);
            }).catch((err) => {
                console.error('Firebase 首次讀取失敗:', err);
                if (cancelled) return;
                setError(isPermissionDenied(err) ? PERMISSION_DENIED : '連線失敗');
                setIsLoading(false);
            });

            // 第二步：設定 onValue 監聽，用於其他裝置的即時同步
            unsub = onValue(rootRef, (snapshot) => {
                store.receive(snapshot.val());
            }, (err) => {
                console.error('Firebase 監聽錯誤:', err);
            });
        };

        start();

        return () => {
            cancelled = true;
            if (unsub) unsub();
            storeRef.current?.dispose();
            storeRef.current = null;
        };
    }, [uid]);

    const saveConfig = useCallback((basic: TaskItem[], shifts: ShiftSection[], statuses: StatusConfig[]) => {
        storeRef.current?.saveConfig(basic, shifts, statuses);
    }, []);

    const saveBoard = useCallback((checked: Record<string, boolean>, handover: HandoverItem[], trash: TrashedItem[]) => {
        storeRef.current?.saveBoard(checked, handover, trash);
    }, []);

    const clearChecks = useCallback((ids?: string[]) => {
        storeRef.current?.clearChecks(ids);
    }, []);

    const saveWorkRecords = useCallback((records: WorkRecord[]) => {
        storeRef.current?.saveWorkRecords(records);
    }, []);

    const saveWorkRecordGroups = useCallback((groups: WorkRecordGroup[]) => {
        storeRef.current?.saveWorkRecordGroups(groups);
    }, []);

    const saveDutyLogConfig = useCallback((config: DutyLogConfig) => {
        storeRef.current?.saveDutyLogConfig(config);
    }, []);

    const saveRadioInventory = useCallback((items: RadioItem[], log: RadioLogEntry[]) => {
        storeRef.current?.saveRadioInventory(items, log);
    }, []);

    return {
        data,
        isLoading,
        error,
        writeFailed,
        saveConfig,
        saveBoard,
        clearChecks,
        saveWorkRecords,
        saveWorkRecordGroups,
        saveDutyLogConfig,
        saveRadioInventory,
    };
}
