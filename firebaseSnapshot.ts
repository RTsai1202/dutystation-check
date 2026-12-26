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

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function parseFirebaseSnapshot(val: any): FirebaseData {
    const now = Date.now();
    const rawTrash: TrashedItem[] = val?.trash || [];
    const workRecords: WorkRecord[] = Array.isArray(val?.workRecords) ? val.workRecords : [];
    const workRecordGroups: WorkRecordGroup[] = Array.isArray(val?.workRecordGroups) ? val.workRecordGroups : [];

    return {
        basicTasks: val?.config?.basic || [],
        // RTDB 不存空陣列：項目刪光的時段沒有 tasks 欄位，要補回來
        shiftSections: (Array.isArray(val?.config?.shifts) ? val.config.shifts : []).map((shift: ShiftSection) =>
            shift.tasks ? shift : { ...shift, tasks: [] }),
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
