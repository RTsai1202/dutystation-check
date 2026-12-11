
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import ReactDOM from 'react-dom';
import { BASIC_TASKS as INITIAL_BASIC_TASKS, DEFAULT_DUTY_LOG_CONFIG, SHIFT_SECTIONS as INITIAL_SHIFT_SECTIONS } from './constants';
import { resolveInitialWorkRecordState } from './workRecordInitialization';
import { CheckboxItem } from './components/CheckboxItem';
import { StatusDropdown } from './components/StatusDropdown';
import ScheduleEditor from './components/ScheduleEditor';
import WorkRecordModal from './components/WorkRecordModal';
import DutyLogModal, { buildDutyLogText, DutyLogFormState, normalizeEquipmentCounts, shouldOfferMondayReboot } from './components/DutyLogModal';
import RadioInventoryPanel from './components/RadioInventoryPanel';
import { DutyLogConfig, TaskItem, ShiftSection, HandoverItem, StatusConfig, WorkRecord, WorkRecordGroup, TrashedItem, RadioItem, RadioLogEntry } from './types';
import { appendRadioLog, applyRadioCounts, radioAwayLines, radioEquipmentOverrides } from './radioInventory';
import {
  DndContext,
  DragOverlay,
  closestCenter,
  pointerWithin,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  type DragOverEvent,
  useDroppable,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Calendar,
  FileText,
  AlertCircle,
  Clock,
  Plus,
  Trash2,
  Edit2,
  Check,
  RefreshCw,
  ExternalLink,
  ChevronRight,
  X,
  RotateCcw,
  Archive,
  ChevronDown,
  ChevronUp,
  Lock,
  Info,
  Copy,
  Search,
  CalendarOff,
} from 'lucide-react';
import { WalkieTalkieIcon } from './components/WalkieTalkieIcon';
import { RichTextEditor } from './components/RichTextEditor';
import { RichTextDisplay } from './components/RichTextDisplay';

import { useFirebaseSync } from './useFirebaseSync';
import { auth, isStationUser, signInStation, STATION_EMAIL } from './firebase';
import { onAuthStateChanged } from 'firebase/auth';

// 舊版密碼閘門存在 localStorage 的記號；改用 Firebase 登入後登入成功時清掉
const LEGACY_AUTH_STORAGE_KEY = 'dutystation_auth';
const DUTY_LOG_TASK_ID = 'basic_log_work';
const LEGACY_DUTY_LOG_LINE_1 = '一、上述時間值班無異狀。';
const LEGACY_DUTY_LOG_LINE_2 = '二、維護駐地安全、值班室清潔，無線電通訊良好。';

const DEFAULT_STATUSES: StatusConfig[] = [
  { id: 'status_pending', label: '待處理', color: '#94a3b8' },
  { id: 'status_progress', label: '處理中', color: '#3b82f6' },
  { id: 'status_urgent', label: '緊急', color: '#ef4444' },
  { id: 'status_done', label: '已完成', color: '#10b981', isDone: true },
];

const getNamespacedId = (shiftId: string, taskId: string) => shiftId + '::' + taskId;

const sanitizeBasicTasks = (tasks: TaskItem[]) => {
  const cleaned = tasks
    .filter(task => {
      if (task.id === DUTY_LOG_TASK_ID) return true;
      const isDuplicateDutyLog = task.label.includes('登打工作紀錄') && /週一|重開|重啟|電腦|08-12/.test(task.label + (task.subtext || ''));
      return !isDuplicateDutyLog;
    })
    .map(task => {
      if (task.id === 'basic_broadcast_vol' && task.subtext === LEGACY_DUTY_LOG_LINE_1) {
        const { subtext, ...rest } = task;
        return rest;
      }
      if (task.id === 'basic_external_line' && task.subtext === LEGACY_DUTY_LOG_LINE_2) {
        const { subtext, ...rest } = task;
        return rest;
      }
      return task;
    });

  if (cleaned.some(task => task.id === DUTY_LOG_TASK_ID)) return cleaned;
  return [...cleaned, { id: DUTY_LOG_TASK_ID, label: '登打工作紀錄', link: 'https://eip.tccfd.gov.tw/login.php' }];
};

const buildDutyLogFromConfig = (rawConfig: Partial<DutyLogConfig> | undefined, rawBasicTasks: TaskItem[] | undefined): DutyLogConfig => {
  const templates = { ...DEFAULT_DUTY_LOG_CONFIG.templates, ...(rawConfig?.templates || {}) };
  const logTaskSubtext = rawBasicTasks?.find(task => task.id === DUTY_LOG_TASK_ID)?.subtext?.trim();
  const legacyLine1 = rawBasicTasks?.find(task => task.id === 'basic_broadcast_vol')?.subtext?.trim();
  const legacyLine2 = rawBasicTasks?.find(task => task.id === 'basic_external_line')?.subtext?.trim();

  if (!rawConfig?.templates && logTaskSubtext) {
    const lines = logTaskSubtext.split('\n').map(line => line.trim()).filter(Boolean);
    templates.line1 = lines[0] || templates.line1;
    templates.line2 = lines[1] || templates.line2;
    templates.incidents = lines[2] || templates.incidents;
    templates.equipment = lines.slice(3).join('\n') || templates.equipment;
  } else if (!rawConfig?.templates) {
    if (legacyLine1) templates.line1 = legacyLine1;
    if (legacyLine2) templates.line2 = legacyLine2;
  }

  return {
    templates,
    equipmentCounts: normalizeEquipmentCounts(rawConfig?.equipmentCounts),
  };
};

// --- 密碼驗證閘門 ---
// 密碼由 Firebase Auth 驗證（分隊共用帳號），原始碼不存密碼。
const loginErrorMessage = (err: unknown): string => {
  const code = (err as { code?: string } | null)?.code ?? '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/invalid-login-credentials' || code === 'auth/missing-password') {
    return '密碼錯誤，請重新輸入';
  }
  if (code === 'auth/too-many-requests') return '錯太多次，請過幾分鐘再試';
  if (code === 'auth/network-request-failed') return '連不上網路，請確認網路後再試';
  return '暫時無法登入，請聯絡值班系統管理人';
};

const PasswordGate: React.FC<{ onAuthenticated: () => void }> = ({ onAuthenticated }) => {
  const [email, setEmail] = useState(STATION_EMAIL);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    try {
      await signInStation(email, password);
      localStorage.removeItem(LEGACY_AUTH_STORAGE_KEY);
      onAuthenticated();
    } catch (err) {
      setError(loginErrorMessage(err));
      setShaking(true);
      setTimeout(() => setShaking(false), 500);
      setPassword('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-blue-900 to-slate-900 flex items-center justify-center p-4">
      <div className={`bg-white/10 backdrop-blur-xl rounded-3xl shadow-2xl border border-white/20 p-8 w-full max-w-sm space-y-6 ${shaking ? 'animate-shake' : ''}`}>
        <div className="text-center space-y-3">
          <div className="w-16 h-16 bg-blue-500/20 rounded-2xl flex items-center justify-center mx-auto">
            <Lock className="w-8 h-8 text-blue-300" />
          </div>
          <h1 className="text-xl font-bold text-white">車籠埔分隊值班系統</h1>
          <p className="text-sm text-blue-200/70">請輸入存取密碼</p>
        </div>

        {/* 帳號欄＋密碼欄＋submit：Chrome 與 Google 密碼管理工具才會跳出「儲存密碼」並自動填入 */}
        <form onSubmit={handleSubmit} method="post" className="space-y-4">
          <div className="space-y-3">
            <label htmlFor="station-email" className="sr-only">帳號</label>
            <input
              id="station-email"
              name="email"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-xl text-blue-100/80 outline-none text-center text-xs focus:border-blue-400"
            />
            <label htmlFor="station-password" className="sr-only">密碼</label>
            <input
              id="station-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(null); }}
              placeholder="請輸入密碼"
              autoFocus
              className={`w-full px-4 py-3 bg-white/10 border-2 rounded-xl text-white placeholder-blue-300/50 outline-none text-center text-lg tracking-widest transition-colors ${error ? 'border-red-400 bg-red-500/10' : 'border-white/20 focus:border-blue-400'
                }`}
            />
            {error && (
              <p className="text-red-400 text-xs text-center mt-2 font-medium">{error}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-bold rounded-xl shadow-lg shadow-blue-500/30 transition-all active:scale-95"
          >
            {submitting ? '登入中…' : '進入系統'}
          </button>
        </form>
      </div>

      <style>{`
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          20%, 60% { transform: translateX(-8px); }
          40%, 80% { transform: translateX(8px); }
        }
        .animate-shake { animation: shake 0.4s ease-in-out; }
      `}</style>
    </div>
  );
};

const App: React.FC = () => {
  // 登入狀態跟著 Firebase：checking＝還在讀裝置上記住的登入，避免密碼畫面閃一下
  const [authState, setAuthState] = useState<'checking' | 'in' | 'out'>(() =>
    isStationUser(auth.currentUser) ? 'in' : 'checking'
  );
  useEffect(() => onAuthStateChanged(auth, (user) => setAuthState(isStationUser(user) ? 'in' : 'out')), []);

  const configLoaded = useRef(false);

  // --- Firebase 即時同步 ---
  const { data: firebaseData, isLoading, error: syncError, saveConfig, saveState, saveWorkRecords, saveWorkRecordGroups, saveTrash, saveDutyLogConfig, saveRadioInventory } = useFirebaseSync();

  // --- Configuration State ---
  const [basicTasks, setBasicTasks] = useState<TaskItem[]>(INITIAL_BASIC_TASKS);
  const [shiftSections, setShiftSections] = useState<ShiftSection[]>(INITIAL_SHIFT_SECTIONS);
  const [statusConfigs, setStatusConfigs] = useState<StatusConfig[]>(DEFAULT_STATUSES);
  const [dutyLogConfig, setDutyLogConfig] = useState<DutyLogConfig>(DEFAULT_DUTY_LOG_CONFIG);

  // --- Operational State ---
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const [handoverItems, setHandoverItems] = useState<HandoverItem[]>([]);
  const [radioItems, setRadioItems] = useState<RadioItem[]>([]);
  const [radioLog, setRadioLog] = useState<RadioLogEntry[]>([]);
  const [showRadioInventory, setShowRadioInventory] = useState(false);
  const [currentDate, setCurrentDate] = useState('');

  // --- UI State ---
  const [selectedShiftId, setSelectedShiftId] = useState('');
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [workRecords, setWorkRecords] = useState<WorkRecord[]>([]);
  const [workRecordGroups, setWorkRecordGroups] = useState<WorkRecordGroup[]>([]);
  const [showWorkRecordModal, setShowWorkRecordModal] = useState(false);
  const [dutyLogForm, setDutyLogForm] = useState<DutyLogFormState | null>(null);
  const [openDutyLogLinksAfterSubmit, setOpenDutyLogLinksAfterSubmit] = useState<string[]>([]);
  const [dutyLogCopyMessage, setDutyLogCopyMessage] = useState('');
  const [trashedItems, setTrashedItems] = useState<TrashedItem[]>([]);
  const [showTrash, setShowTrash] = useState(false);
  const [showHiddenTasksModal, setShowHiddenTasksModal] = useState(false);

  // --- 從 Firebase 載入資料 ---
  useEffect(() => {
    if (!firebaseData) return;
    const rawBasicTasks = firebaseData.basicTasks?.length > 0 ? firebaseData.basicTasks : INITIAL_BASIC_TASKS;
    setBasicTasks(sanitizeBasicTasks(rawBasicTasks));
    if (firebaseData.shiftSections?.length > 0) setShiftSections(firebaseData.shiftSections);
    if (firebaseData.statusConfigs?.length > 0) setStatusConfigs(firebaseData.statusConfigs);
    setDutyLogConfig(buildDutyLogFromConfig(firebaseData.dutyLogConfig, rawBasicTasks));
    setCheckedItems(firebaseData.checkedItems || {});
    setHandoverItems(firebaseData.handoverItems || []);
    const initialWorkRecordState = resolveInitialWorkRecordState(firebaseData);
    setWorkRecords(initialWorkRecordState.workRecords);
    setWorkRecordGroups(initialWorkRecordState.workRecordGroups);
    setTrashedItems(firebaseData.trashedItems || []);
    setRadioItems(firebaseData.radioItems || []);
    setRadioLog(firebaseData.radioLog || []);
    configLoaded.current = true;
  }, [firebaseData]);

  // --- 初始化日期與時段 ---
  useEffect(() => {
    const updateTime = () => {
      const date = new Date();
      setCurrentDate(date.toLocaleDateString('zh-TW', {
        year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long'
      }));
    };
    updateTime();

    const hour = new Date().getHours();
    if (hour >= 8 && hour < 12) setSelectedShiftId('shift_0812');
    else if (hour >= 12 && hour < 18) setSelectedShiftId('shift_1218');
    else if (hour >= 18 && hour < 22) setSelectedShiftId('shift_1822');
    else setSelectedShiftId('shift_2206');
  }, []);

  // --- 自動同步到 Firebase ---
  useEffect(() => {
    if (!configLoaded.current) return;
    saveConfig(basicTasks, shiftSections, statusConfigs);
  }, [basicTasks, shiftSections, statusConfigs]);

  useEffect(() => {
    if (!configLoaded.current) return;
    saveState(checkedItems, handoverItems);
  }, [checkedItems, handoverItems]);

  useEffect(() => {
    if (!configLoaded.current) return;
    saveWorkRecords(workRecords);
  }, [workRecords]);

  useEffect(() => {
    if (!configLoaded.current) return;
    saveWorkRecordGroups(workRecordGroups);
  }, [workRecordGroups]);

  useEffect(() => {
    if (!configLoaded.current) return;
    saveTrash(trashedItems);
  }, [trashedItems]);

  useEffect(() => {
    if (!configLoaded.current) return;
    saveDutyLogConfig(dutyLogConfig);
  }, [dutyLogConfig]);

  // --- Helper: Check if task should be visible based on day/month ---
  const isTaskVisible = (task: TaskItem): boolean => {
    const now = new Date();
    const currentDay = now.getDay(); // 0-6
    const currentMonth = now.getMonth() + 1; // 1-12

    if (task.showOnDays && !task.showOnDays.includes(currentDay)) return false;
    if (task.showInMonths && !task.showInMonths.includes(currentMonth)) return false;
    return true;
  };

  // Filter tasks for display
  const visibleBasicTasks = basicTasks.filter(isTaskVisible);
  const visibleShiftSections = shiftSections.map(section => ({
    ...section,
    tasks: section.tasks.filter(isTaskVisible)
  }));

  // Tasks hidden today due to showOnDays / showInMonths schedule
  type HiddenTaskEntry = { task: TaskItem; sectionId: string; sectionTitle: string };
  const hiddenTasks: HiddenTaskEntry[] = [
    ...basicTasks
      .filter(t => !isTaskVisible(t) && (t.showOnDays?.length || t.showInMonths?.length))
      .map(task => ({ task, sectionId: 'basic', sectionTitle: '基本事項' })),
    ...shiftSections.flatMap(section =>
      section.tasks
        .filter(t => !isTaskVisible(t) && (t.showOnDays?.length || t.showInMonths?.length))
        .map(task => ({ task, sectionId: section.id, sectionTitle: section.title }))
    ),
  ];

  // --- Handlers ---
  const handleToggle = (uniqueId: string) => {
    setCheckedItems(prev => ({ ...prev, [uniqueId]: !prev[uniqueId] }));
  };

  const clearShiftChecks = () => {
    setCheckedItems(prev => {
      const next = { ...prev };
      // Clear basic tasks for this shift
      basicTasks.forEach(t => { delete next[getNamespacedId(selectedShiftId, t.id)]; });
      // Clear shift-specific tasks
      if (activeShiftData) {
        activeShiftData.tasks.forEach(t => { delete next[t.id]; });
      }
      return next;
    });
  };

  const clearAllShiftChecks = () => {
    setCheckedItems(prev => {
      const next = { ...prev };
      shiftSections.forEach(section => {
        basicTasks.forEach(t => { delete next[getNamespacedId(section.id, t.id)]; });
        section.tasks.forEach(t => { delete next[t.id]; });
      });
      return next;
    });
  };

  const activeShiftData = visibleShiftSections.find(s => s.id === selectedShiftId);

  const resetConfig = () => {
    if (window.confirm('確定要恢復預設值嗎？這將覆蓋所有自定義任務與狀態。')) {
      setBasicTasks(INITIAL_BASIC_TASKS);
      setShiftSections(INITIAL_SHIFT_SECTIONS);
      setStatusConfigs(DEFAULT_STATUSES);
      setDutyLogConfig(DEFAULT_DUTY_LOG_CONFIG);
      setHandoverItems([]);
    }
  };

  const handleAddTask = (sectionId: string) => {
    const newTask: TaskItem = { id: `task_${Date.now()}`, label: '新項目', subtext: '' };
    if (sectionId === 'basic') setBasicTasks([...basicTasks, newTask]);
    else if (sectionId === 'handover') {
      const newH: HandoverItem = { ...newTask, statusId: statusConfigs[0]?.id || '' };
      setHandoverItems([newH, ...handoverItems]);
    } else {
      setShiftSections(shiftSections.map(s => s.id === sectionId ? { ...s, tasks: [...s.tasks, newTask] } : s));
    }
    setEditingTaskId(newTask.id);
  };

  const handleDeleteTask = (taskId: string, sectionId: string) => {
    if (sectionId === 'basic') setBasicTasks(basicTasks.filter(t => t.id !== taskId));
    else if (sectionId === 'handover') setHandoverItems(handoverItems.filter(t => t.id !== taskId));
    else setShiftSections(shiftSections.map(s => s.id === sectionId ? { ...s, tasks: s.tasks.filter(t => t.id !== taskId) } : s));
  };

  const handleUpdateTask = (taskId: string, sectionId: string, updates: any) => {
    if (sectionId === 'basic') setBasicTasks(basicTasks.map(t => t.id === taskId ? { ...t, ...updates } : t));
    else if (sectionId === 'handover') setHandoverItems(handoverItems.map(t => t.id === taskId ? { ...t, ...updates } : t));
    else setShiftSections(shiftSections.map(s => s.id === sectionId ? { ...s, tasks: s.tasks.map(t => t.id === taskId ? { ...t, ...updates } : t) } : s));
  };

  const setHandoverStatus = (taskId: string, statusId: string) => {
    const targetStatus = statusConfigs.find(s => s.id === statusId);
    if (targetStatus?.isDone) {
      // Move to trash instead of just hiding
      const item = handoverItems.find(i => i.id === taskId);
      if (item) {
        setTrashedItems(prev => [{ ...item, statusId, trashedAt: Date.now() }, ...prev]);
        setHandoverItems(prev => prev.filter(i => i.id !== taskId));
      }
    } else {
      setHandoverItems(prev => prev.map(item =>
        item.id === taskId ? { ...item, statusId } : item
      ));
    }
  };

  const restoreFromTrash = (itemId: string) => {
    const item = trashedItems.find(i => i.id === itemId);
    if (!item) return;
    const firstNonDoneStatus = statusConfigs.find(s => !s.isDone);
    const { trashedAt, ...handoverItem } = item;
    setHandoverItems(prev => [{ ...handoverItem, statusId: firstNonDoneStatus?.id || statusConfigs[0]?.id || '' }, ...prev]);
    setTrashedItems(prev => prev.filter(i => i.id !== itemId));
  };

  const clearTrash = () => {
    if (window.confirm('確定要清空垃圾桶嗎？此操作無法復原。')) {
      setTrashedItems([]);
    }
  };

  // 無線電清點只在使用者操作時寫入，避免收到別台裝置的更新又寫回去
  const handleRadioChange = (items: RadioItem[], logEntries: RadioLogEntry[] = []) => {
    const nextLog = logEntries.length ? appendRadioLog(radioLog, logEntries) : radioLog;
    setRadioItems(items);
    setRadioLog(nextLog);
    saveRadioInventory(items, nextLog);
  };

  // 工作紀錄視窗開著時改了清點，預覽跟著更新
  useEffect(() => {
    setDutyLogForm(prev => prev ? {
      ...prev,
      equipmentCounts: applyRadioCounts(prev.equipmentCounts, radioItems),
      radioLines: radioAwayLines(radioItems),
    } : prev);
  }, [radioItems]);

  const openDutyLogModal = (linksAfterSubmit: string[] = []) => {
    const showMondayRebootOption = shouldOfferMondayReboot(new Date());
    setOpenDutyLogLinksAfterSubmit(linksAfterSubmit);
    setDutyLogForm({
      templates: { ...dutyLogConfig.templates },
      fireCount: 0,
      emsCount: 0,
      rescueCount: 0,
      otherCount: 0,
      equipmentCounts: applyRadioCounts(dutyLogConfig.equipmentCounts, radioItems),
      radioLines: radioAwayLines(radioItems),
      supplements: [],
      includeMondayReboot: showMondayRebootOption,
      showMondayRebootOption,
    });
  };

  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
  }, []);

  const handleDutyLogSubmit = async () => {
    if (!dutyLogForm) return;

    const nextConfig: DutyLogConfig = {
      templates: dutyLogForm.templates,
      equipmentCounts: applyRadioCounts(normalizeEquipmentCounts(dutyLogForm.equipmentCounts), radioItems),
    };
    const nextForm = { ...dutyLogForm, equipmentCounts: nextConfig.equipmentCounts, radioLines: radioAwayLines(radioItems) };
    const text = buildDutyLogText(nextForm);

    // 同步在使用者 gesture 內：先觸發剪貼簿寫入（不 await，免得 window.open 被當成非 gesture 而被擋）
    const copyPromise = copyText(text);

    // 同步開啟分頁（必須在 await 之前，且也要在 window.open 切焦點之前完成 clipboard 呼叫）
    const linksToOpen = openDutyLogLinksAfterSubmit;
    linksToOpen.forEach(url => {
      window.open(url, '_blank', 'noopener');
    });
    setOpenDutyLogLinksAfterSubmit([]);

    // 自動勾起「登打工作紀錄」這個 checkbox
    const dutyLogCheckId = getNamespacedId(selectedShiftId, DUTY_LOG_TASK_ID);
    setCheckedItems(prev => ({ ...prev, [dutyLogCheckId]: true }));

    await copyPromise;
    setDutyLogConfig(nextConfig);
    setDutyLogForm(null);
    setDutyLogCopyMessage('已複製值班工作紀錄');
    window.setTimeout(() => setDutyLogCopyMessage(''), 2200);
  };

  // --- Mobile detection ---
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // --- DnD Setup (disabled on mobile) ---
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: isMobile ? Infinity : 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const [activeTask, setActiveTask] = useState<TaskItem | null>(null);

  // Helper: find which container a task belongs to
  const findContainer = (taskId: string): string | null => {
    if (basicTasks.find(t => t.id === taskId)) return 'basic';
    if (handoverItems.find(t => t.id === taskId)) return 'handover';
    for (const s of shiftSections) {
      if (s.tasks.find(t => t.id === taskId)) return s.id;
    }
    return null;
  };

  // Helper: get tasks from a container
  const getContainerTasks = (containerId: string): TaskItem[] => {
    if (containerId === 'basic') return basicTasks;
    if (containerId === 'handover') return handoverItems;
    return shiftSections.find(s => s.id === containerId)?.tasks || [];
  };

  // Helper: set tasks for a container
  const setContainerTasks = (containerId: string, tasks: TaskItem[]) => {
    if (containerId === 'basic') setBasicTasks(tasks);
    else if (containerId === 'handover') setHandoverItems(tasks as HandoverItem[]);
    else setShiftSections(prev => prev.map(s => s.id === containerId ? { ...s, tasks } : s));
  };

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const container = findContainer(active.id as string);
    if (!container) return;
    const tasks = getContainerTasks(container);
    setActiveTask(tasks.find(t => t.id === active.id) || null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveTask(null);
    console.log('[DnD] dragEnd:', { activeId: active.id, overId: over?.id, overData: over?.data?.current });
    if (!over || active.id === over.id) return;

    const activeId = active.id as string;
    const overId = over.id as string;
    const sourceContainer = findContainer(activeId);
    console.log('[DnD] source:', sourceContainer, '| overId:', overId);
    if (!sourceContainer) return;

    // Check if dropped on a shift tab
    const shiftTabTarget = shiftSections.find(s => overId === `tab_${s.id}`);
    if (shiftTabTarget) {
      // Don't allow handover items to move to shift tabs
      if (sourceContainer === 'handover') return;
      const sourceTasks = getContainerTasks(sourceContainer);
      const task = sourceTasks.find(t => t.id === activeId);
      if (!task) return;

      if (sourceContainer === 'basic') {
        // basic → shift tab
        setBasicTasks(prev => prev.filter(t => t.id !== activeId));
        setShiftSections(prev => prev.map(s =>
          s.id === shiftTabTarget.id ? { ...s, tasks: [...s.tasks, task] } : s
        ));
      } else {
        // shift → shift tab (must be atomic to avoid race condition)
        setShiftSections(prev => prev.map(s => {
          if (s.id === sourceContainer && s.id === shiftTabTarget.id) {
            return s; // same section, no-op
          }
          if (s.id === sourceContainer) {
            return { ...s, tasks: s.tasks.filter(t => t.id !== activeId) };
          }
          if (s.id === shiftTabTarget.id) {
            return { ...s, tasks: [...s.tasks, task] };
          }
          return s;
        }));
      }
      return;
    }

    // Check if dropped on a container header
    const targetContainer = findContainer(overId) || (['basic', 'handover'].includes(overId) ? overId : shiftSections.find(s => s.id === overId)?.id || null);

    if (!targetContainer) return;

    // Don't allow cross moves involving handover
    if (sourceContainer === 'handover' && targetContainer !== 'handover') return;
    if (sourceContainer !== 'handover' && targetContainer === 'handover') return;

    if (sourceContainer === targetContainer) {
      // Same container: reorder
      const tasks = getContainerTasks(sourceContainer);
      const oldIdx = tasks.findIndex(t => t.id === activeId);
      const newIdx = tasks.findIndex(t => t.id === overId);
      if (oldIdx !== -1 && newIdx !== -1) {
        setContainerTasks(sourceContainer, arrayMove(tasks, oldIdx, newIdx));
      }
    } else {
      // Cross container: move
      const sourceTasks = getContainerTasks(sourceContainer);
      const targetTasks = getContainerTasks(targetContainer);
      const task = sourceTasks.find(t => t.id === activeId);
      if (!task) return;
      const overIdx = targetTasks.findIndex(t => t.id === overId);
      const insertIdx = overIdx !== -1 ? overIdx : targetTasks.length;
      setContainerTasks(sourceContainer, sourceTasks.filter(t => t.id !== activeId));
      const newTargetTasks = [...targetTasks];
      newTargetTasks.splice(insertIdx, 0, task);
      setContainerTasks(targetContainer, newTargetTasks);
    }
  };



  // --- 密碼驗證 ---
  if (authState === 'checking') {
    return null;
  }
  if (authState === 'out') {
    return <PasswordGate onAuthenticated={() => setAuthState('in')} />;
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mx-auto"></div>
          <p className="text-gray-500 text-sm font-medium">載入資料中...</p>
        </div>
      </div>
    );
  }

  if (syncError) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center space-y-4">
          <p className="text-red-600 text-lg font-bold">{syncError}</p>
          <p className="text-gray-500 text-sm">無法連線到資料庫，請檢查網路後重新整理頁面。</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium"
          >
            重新整理
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-10">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-50 shadow-sm">
        <div className="w-full max-w-[98%] mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="">
              <img src={`${import.meta.env.BASE_URL}mocking_monkey.svg`} alt="Mocking Monkey" className="w-14 h-14 object-contain transform hover:scale-110 transition-transform duration-200 -ml-2" />
            </div>
            <h1 className="text-xl font-bold text-gray-900">車籠埔分隊值班 Checklist</h1>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden md:flex items-center gap-2 text-gray-600 bg-gray-100 px-3 py-1.5 rounded-full text-sm font-medium">
              <Calendar className="w-4 h-4" />
              <span>{currentDate}</span>
            </div>


          </div>
        </div>
      </header>

      <main className="w-full max-w-[98%] mx-auto px-4 py-6 space-y-6">


        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="hidden md:grid grid-cols-2 md:grid-cols-4 gap-3">
            {shiftSections.map((section) => (
              <ShiftTabDroppable
                key={section.id}
                section={section}
                isActive={selectedShiftId === section.id}
                onClick={() => setSelectedShiftId(section.id)}
                isEditMode={true}
              />
            ))}
          </div>

          <div className="hidden md:flex justify-end gap-2">
            <button
              onClick={() => setShowRadioInventory(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-500 hover:text-sky-600 hover:bg-sky-50 rounded-lg border border-gray-200 hover:border-sky-200 transition-all"
            >
              <WalkieTalkieIcon size={13} />
              無線電清點
            </button>
            <button
              onClick={() => setShowWorkRecordModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg border border-gray-200 hover:border-blue-200 transition-all"
              title="工作記錄模板"
            >
              <FileText size={13} />
              工作記錄
            </button>
            <button
              onClick={() => setShowHiddenTasksModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-500 hover:text-purple-600 hover:bg-purple-50 rounded-lg border border-gray-200 hover:border-purple-200 transition-all"
              title="檢視/編輯今日未顯示的排程項目"
            >
              <CalendarOff size={13} />
              排程外項目
              {hiddenTasks.length > 0 && (
                <span className="ml-0.5 text-[10px] font-bold px-1.5 py-0.5 bg-purple-100 text-purple-600 rounded-full">
                  {hiddenTasks.length}
                </span>
              )}
            </button>
            <button
              onClick={clearShiftChecks}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-lg border border-gray-200 hover:border-red-200 transition-all"
              title="清空此時段所有勾選"
            >
              <RotateCcw size={13} />
              一鍵清空該時段
            </button>
            <button
              onClick={clearAllShiftChecks}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-lg border border-gray-200 hover:border-red-200 transition-all"
              title="清空所有時段勾選"
            >
              <RotateCcw size={13} />
              一鍵清空所有時段
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="hidden md:block order-2 lg:order-none">
              <DroppableSection
                id="basic"
                title="基本事項"
                icon={<AlertCircle className="w-5 h-5 text-yellow-400" />}
                color="bg-gray-800"
                showAdd={true}
                onAdd={() => handleAddTask('basic')}
                items={visibleBasicTasks}
              >
                {visibleBasicTasks.map(task => (
                  <SortableTask
                    key={task.id}
                    task={task}
                    sectionId="basic"
                    isEditMode={true}
                    isChecked={!!checkedItems[getNamespacedId(selectedShiftId, task.id)]}
                    onToggle={() => handleToggle(getNamespacedId(selectedShiftId, task.id))}
                    onOpenDutyLogModal={openDutyLogModal}
                    isEditing={editingTaskId === task.id}
                    setEditing={() => setEditingTaskId(editingTaskId === task.id ? null : task.id)}
                    onDelete={() => handleDeleteTask(task.id, 'basic')}
                    onUpdate={(upd) => handleUpdateTask(task.id, 'basic', upd)}
                    workRecords={workRecords}
                  />
                ))}
              </DroppableSection>
            </div>

            <div className="hidden md:block order-3 lg:order-none">
              <DroppableSection
                id={activeShiftData?.id || selectedShiftId}
                title={activeShiftData?.title || '值班項目'}
                icon={<Clock className="w-5 h-5 text-white/90" />}
                color={activeShiftData?.colorClass || 'bg-blue-600'}
                showAdd={true}
                onAdd={() => activeShiftData && handleAddTask(activeShiftData.id)}
                items={activeShiftData?.tasks || []}
              >
                {activeShiftData?.tasks.map(task => (
                  <SortableTask
                    key={task.id}
                    task={task}
                    sectionId={activeShiftData.id}
                    isEditMode={true}
                    isChecked={!!checkedItems[task.id]}
                    onToggle={() => handleToggle(task.id)}
                    isEditing={editingTaskId === task.id}
                    setEditing={() => setEditingTaskId(editingTaskId === task.id ? null : task.id)}
                    onDelete={() => handleDeleteTask(task.id, activeShiftData.id)}
                    onUpdate={(upd) => handleUpdateTask(task.id, activeShiftData.id, upd)}
                    workRecords={workRecords}
                  />
                ))}
              </DroppableSection>
            </div>

            <div className="order-1 lg:order-none">
              <DroppableSection
                id="handover"
                title="近期注意、交接事項"
                icon={<FileText className="w-5 h-5 text-white/90" />}
                color="bg-indigo-600"
                showAdd={true}
                onAdd={() => handleAddTask('handover')}
                items={handoverItems}
                headerExtra={
                  <button
                    onClick={() => setShowTrash(!showTrash)}
                    className={`bg-white/20 hover:bg-white/30 p-1.5 rounded-lg transition-colors flex items-center gap-1 text-xs font-bold ${showTrash ? 'bg-white/30' : ''}`}
                    title="垃圾桶"
                  >
                    <Trash2 size={14} />
                  </button>
                }
              >
                {handoverItems.map(item => (
                  <SortableTask
                    key={item.id}
                    task={item}
                    sectionId="handover"
                    isEditMode={true}
                    isEditing={editingTaskId === item.id}
                    setEditing={() => setEditingTaskId(editingTaskId === item.id ? null : item.id)}
                    onDelete={() => handleDeleteTask(item.id, 'handover')}
                    onUpdate={(upd) => handleUpdateTask(item.id, 'handover', upd)}
                    statusConfigs={statusConfigs}
                    onSelectStatus={(statusId: string) => setHandoverStatus(item.id, statusId)}
                    onUpdateStatuses={setStatusConfigs}
                    isHandover
                    workRecords={workRecords}
                  />
                ))}
                {handoverItems.length === 0 && (
                  <div className="text-center py-10 text-gray-400 text-sm italic">目前無待辦交接事項</div>
                )}

                {/* Trash Panel */}
                {showTrash && (
                  <div className="mt-4 border-t-2 border-dashed border-gray-200 pt-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2 text-gray-500">
                        <Trash2 size={16} className="text-gray-400" />
                        <span className="text-sm font-bold">垃圾桶</span>
                        <span className="text-xs text-gray-400">（{trashedItems.length} 項，30 天自動清空）</span>
                      </div>
                      {trashedItems.length > 0 && (
                        <button
                          onClick={clearTrash}
                          className="text-xs text-red-400 hover:text-red-600 hover:bg-red-50 px-2.5 py-1.5 rounded-lg transition-colors font-medium flex items-center gap-1"
                        >
                          <Trash2 size={12} /> 清空
                        </button>
                      )}
                    </div>
                    {trashedItems.length === 0 ? (
                      <div className="text-center py-6 text-gray-300 text-sm italic">垃圾桶是空的</div>
                    ) : (
                      <div className="space-y-2">
                        {trashedItems.map(item => {
                          const daysLeft = Math.max(0, Math.ceil(((30 * 24 * 60 * 60 * 1000) - (Date.now() - item.trashedAt)) / (24 * 60 * 60 * 1000)));
                          const trashedDate = new Date(item.trashedAt).toLocaleDateString('zh-TW', { month: 'short', day: 'numeric' });
                          return (
                            <div key={item.id} className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100 group hover:bg-gray-100 transition-colors">
                              <div className="flex-grow min-w-0">
                                <div className="text-sm text-gray-500 line-through truncate">{item.label}</div>
                                {item.subtext && <div className="text-[11px] text-gray-400 truncate mt-0.5">{item.subtext}</div>}
                                <div className="text-[10px] text-gray-400 mt-1 flex items-center gap-2">
                                  <span>{trashedDate} 完成</span>
                                  <span>·</span>
                                  <span className={daysLeft <= 7 ? 'text-red-400' : ''}>{daysLeft} 天後自動清除</span>
                                </div>
                              </div>
                              <button
                                onClick={() => restoreFromTrash(item.id)}
                                className="flex-shrink-0 text-xs text-indigo-400 hover:text-indigo-600 hover:bg-indigo-50 px-2.5 py-1.5 rounded-lg transition-colors font-medium flex items-center gap-1 opacity-0 group-hover:opacity-100"
                                title="還原"
                              >
                                <RotateCcw size={12} /> 還原
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </DroppableSection>
            </div>
          </div>

          <DragOverlay>
            {activeTask ? (
              <div className="bg-white rounded-lg shadow-2xl border-2 border-blue-400 p-3 opacity-90 max-w-xs">
                <div className="font-medium text-gray-800 text-sm">{activeTask.label}</div>
                {activeTask.subtext && <div className="text-xs text-gray-500 mt-1">{activeTask.subtext}</div>}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>


        <HiddenTasksModal
          isOpen={showHiddenTasksModal}
          onClose={() => setShowHiddenTasksModal(false)}
          entries={hiddenTasks}
          onUpdateTask={handleUpdateTask}
          onDeleteTask={handleDeleteTask}
        />
        <WorkRecordModal
          isOpen={showWorkRecordModal}
          onClose={() => setShowWorkRecordModal(false)}
          records={workRecords}
          onUpdateRecords={setWorkRecords}
          groups={workRecordGroups}
          onUpdateGroups={setWorkRecordGroups}
        />
        <DutyLogModal
          form={dutyLogForm}
          onChange={setDutyLogForm}
          onClose={() => {
            setDutyLogForm(null);
            setOpenDutyLogLinksAfterSubmit([]);
          }}
          onSubmit={handleDutyLogSubmit}
          handoverItems={handoverItems}
          onUpdateHandoverItems={setHandoverItems}
          onSelectHandoverStatus={setHandoverStatus}
          statusConfigs={statusConfigs}
          onUpdateStatuses={setStatusConfigs}
          defaultHandoverStatusId={statusConfigs[0]?.id || ''}
          radioOverrides={radioEquipmentOverrides(radioItems)}
          onOpenRadioInventory={() => setShowRadioInventory(true)}
        />
        {showRadioInventory && (
          <div
            className="fixed inset-0 z-[10010] flex justify-center bg-black/40 p-3 md:p-6"
            onMouseDown={(e) => { if (e.target === e.currentTarget) setShowRadioInventory(false); }}
          >
            <div className="h-full w-full max-w-[1800px]">
              <RadioInventoryPanel items={radioItems} log={radioLog} onChange={handleRadioChange} onClose={() => setShowRadioInventory(false)} />
            </div>
          </div>
        )}
        {dutyLogCopyMessage && (
          <div className="fixed bottom-6 left-1/2 z-[10000] -translate-x-1/2 rounded-full bg-gray-900 px-5 py-2.5 text-sm font-bold text-white shadow-xl">
            {dutyLogCopyMessage}
          </div>
        )}
      </main>
    </div>
  );
};

// --- Droppable Section Container ---
const DroppableSection: React.FC<{
  id: string;
  title: string;
  icon: React.ReactNode;
  color: string;
  children: React.ReactNode;
  showAdd: boolean;
  onAdd: () => void;
  items: TaskItem[];
  headerExtra?: React.ReactNode;
}> = ({ id, title, icon, color, children, showAdd, onAdd, items, headerExtra }) => {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <SortableContext items={items.map(t => t.id)} strategy={verticalListSortingStrategy}>
      <div
        ref={setNodeRef}
        className={`bg-white rounded-xl shadow-sm border-2 flex flex-col overflow-hidden min-h-[400px] transition-all duration-200 ${isOver ? 'border-blue-400 ring-2 ring-blue-200 bg-blue-50/30' : 'border-gray-200'
          }`}
      >
        <div className={`${color} px-5 py-4 text-white flex justify-between items-center sticky top-0 z-10`}>
          <div className="flex items-center gap-2">
            {icon}
            <h2 className="text-lg font-bold">{title}</h2>
          </div>
          <div className="flex items-center gap-2">
            {headerExtra}
            {showAdd && (
              <button onClick={onAdd} className="bg-white/20 hover:bg-white/30 p-1.5 rounded-lg transition-colors flex items-center gap-1 text-xs font-bold">
                <Plus size={14} /> 新增
              </button>
            )}
          </div>
        </div>
        <div className="p-4 space-y-3 flex-grow overflow-y-auto">
          {children}
          {showAdd && (
            <button
              onClick={onAdd}
              className="w-full py-3 border-2 border-dashed border-gray-200 hover:border-blue-400 hover:bg-blue-50/50 rounded-xl text-gray-400 hover:text-blue-500 transition-all duration-200 flex items-center justify-center gap-2 text-sm font-medium group mt-2"
            >
              <Plus size={16} className="group-hover:scale-110 transition-transform" /> 新增項目
            </button>
          )}
        </div>
      </div>
    </SortableContext>
  );
};

// --- Shift Tab Droppable ---
const ShiftTabDroppable: React.FC<{
  section: ShiftSection;
  isActive: boolean;
  onClick: () => void;
  isEditMode: boolean;
}> = ({ section, isActive, onClick, isEditMode }) => {
  const { setNodeRef, isOver } = useDroppable({ id: `tab_${section.id}`, disabled: !isEditMode || isActive });
  return (
    <button
      ref={setNodeRef}
      onClick={onClick}
      className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${isOver
        ? 'bg-blue-100 border-blue-500 text-blue-700 ring-2 ring-blue-300 scale-105'
        : isActive
          ? 'bg-blue-600 border-blue-600 text-white shadow-md'
          : 'bg-white border-gray-200 text-gray-600 hover:bg-blue-50'
        }`}
    >
      <span className="text-base font-bold">{section.title}</span>
      <span className={`text-xs font-mono mt-1 ${isOver ? 'text-blue-500' : isActive ? 'text-blue-100' : 'text-gray-500'
        }`}>{section.timeRange}</span>
      {isOver && <span className="text-[10px] text-blue-500 font-bold mt-1">放這裡</span>}
    </button>
  );
};

// --- Context Menu ---
const ContextMenu: React.FC<{
  x: number;
  y: number;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}> = ({ x, y, onEdit, onDelete, onClose }) => {
  React.useEffect(() => {
    const handleClick = () => onClose();
    const handleScroll = () => onClose();
    document.addEventListener('click', handleClick);
    document.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('scroll', handleScroll, true);
    };
  }, [onClose]);

  // Ensure menu stays within viewport
  const style: React.CSSProperties = {
    position: 'fixed',
    left: Math.min(x, window.innerWidth - 160),
    top: Math.min(y, window.innerHeight - 100),
    zIndex: 9999,
  };

  return ReactDOM.createPortal(
    <div style={style} className="bg-white rounded-xl shadow-2xl border border-gray-200 py-1.5 min-w-[140px] animate-in fade-in zoom-in-95 duration-150" onClick={e => e.stopPropagation()}>
      <button
        onClick={(e) => { e.stopPropagation(); onEdit(); onClose(); }}
        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-gray-700 hover:bg-blue-50 hover:text-blue-600 transition-colors"
      >
        <Edit2 size={14} /> 編輯
      </button>
      <div className="border-t border-gray-100 mx-2" />
      <button
        onClick={(e) => { e.stopPropagation(); onDelete(); onClose(); }}
        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-red-500 hover:bg-red-50 hover:text-red-600 transition-colors"
      >
        <Trash2 size={14} /> 刪除
      </button>
    </div>,
    document.body
  );
};

// --- Header with Right-Click Context Menu ---
const HeaderWithContextMenu: React.FC<{
  task: any;
  dragHandleProps?: any;
  onEdit: () => void;
  onDelete: () => void;
}> = ({ task, dragHandleProps, onEdit, onDelete }) => {
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <div
        {...dragHandleProps}
        className="mt-4 mb-2 group flex items-center gap-2 md:cursor-grab md:active:cursor-grabbing md:touch-none"
        onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY }); }}
      >
        <h4 className="font-bold text-gray-800 flex items-center gap-2">
          <span className="w-1 h-4 bg-gray-500 rounded-full"></span>
          {task.label}
        </h4>
      </div>
      {ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} onEdit={onEdit} onDelete={onDelete} onClose={() => setCtxMenu(null)} />}
    </>
  );
};

// --- Edit Mode Task with Checkbox + Right-Click ---
const EditModeTask: React.FC<{
  task: any;
  isChecked?: boolean;
  onToggle?: (linksAfterSubmit?: string[]) => void;
  dragHandleProps?: any;
  onEdit: () => void;
  onDelete: () => void;
  linkedRecords?: WorkRecord[];
  onCopyRecord?: (record: WorkRecord, pendingUrls?: string[]) => void;
  showRecordPicker?: { urls: string[] } | false;
  setShowRecordPicker?: (v: { urls: string[] } | false) => void;
  onOpenDutyLogModal?: (urls?: string[]) => void;
}> = ({ task, isChecked, onToggle, dragHandleProps, onEdit, onDelete, linkedRecords, onCopyRecord, showRecordPicker, setShowRecordPicker, onOpenDutyLogModal }) => {
  const [justChecked, setJustChecked] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [showNotes, setShowNotes] = useState(false);

  // ESC to close notes popup
  useEffect(() => {
    if (!showNotes) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setShowNotes(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [showNotes]);

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isChecked && onToggle) {
      setJustChecked(true);
      setTimeout(() => setJustChecked(false), 1500);
    }
    onToggle?.();
  };

  return (
    <>
      <div
        {...dragHandleProps}
        className={`group flex items-start gap-3 p-3 rounded-lg border transition-all duration-200 relative overflow-hidden flex-wrap md:cursor-grab md:active:cursor-grabbing md:touch-none ${isChecked
          ? 'bg-blue-50 border-blue-200 shadow-sm'
          : 'bg-white border-gray-100 hover:border-gray-300 hover:bg-gray-50'
          }`}
        onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY }); }}
      >
        {/* Dopamine ripple */}
        {justChecked && <div className="dopamine-ripple" />}


        {/* Checkbox - only this toggles */}
        <div
          onClick={handleCheckboxClick}
          className={`
            flex-shrink-0 w-6 h-6 rounded border-2 flex items-center justify-center cursor-pointer
            transition-all duration-200 relative z-10
            ${isChecked
              ? 'bg-blue-600 border-blue-600 shadow-md shadow-blue-300/50'
              : 'border-gray-300 group-hover:border-blue-400 hover:scale-110'}
            ${justChecked ? 'checkbox-pop' : ''}
          `}
        >
          {isChecked && (
            <Check size={16} className={`text-white ${justChecked ? 'check-draw' : ''}`} strokeWidth={3} />
          )}
        </div>

        {/* Content */}
        <div className="flex-grow min-w-0">
          <div className={`text-base leading-snug select-none whitespace-pre-wrap ${isChecked ? 'text-gray-800 font-medium' : 'text-gray-600'}`}>
            {task.label}
          </div>
          {task.subtext && <RichTextDisplay html={task.subtext} className="text-xs text-gray-500 mt-1" />}
          {(task.showOnDays?.length || task.showInMonths?.length) && (
            <div className="text-[10px] text-gray-400 mt-1 flex items-center gap-1">
              <Calendar size={10} />
              {task.showOnDays?.length ? `每週${task.showOnDays.map((d: number) => ['日', '一', '二', '三', '四', '五', '六'][d]).join('、')}` : ''}
              {task.showOnDays?.length && task.showInMonths?.length ? ' · ' : ''}
              {task.showInMonths?.length ? `${task.showInMonths.join(',')}月` : ''}
            </div>
          )}
        </div>

        {/* Action icons - inline */}
        {(task.notes || task.link || (linkedRecords && linkedRecords.length > 0)) && (
          <div className="flex-shrink-0 flex items-center gap-1 ml-1">
            {linkedRecords && linkedRecords.length > 0 && !task.link && onCopyRecord && setShowRecordPicker && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (linkedRecords.length === 1) {
                    onCopyRecord(linkedRecords[0]);
                  } else {
                    setShowRecordPicker(showRecordPicker ? false : { urls: [] });
                  }
                }}
                className="text-gray-400 hover:text-teal-600 p-1.5 rounded-md hover:bg-teal-50 transition-colors"
                title={linkedRecords.length === 1 ? `複製：${linkedRecords[0].title}` : `複製工作紀錄（${linkedRecords.length} 筆）`}
              >
                <Copy size={16} />
              </button>
            )}
            {task.notes && (
              <button
                onClick={(e) => { e.stopPropagation(); setShowNotes(!showNotes); }}
                className={`p-1.5 rounded-md transition-colors ${showNotes
                  ? 'text-amber-600 bg-amber-50'
                  : 'text-gray-400 hover:text-amber-600 hover:bg-amber-50'
                  }`}
                title="查看筆記"
              >
                <Info size={16} />
              </button>
            )}
            {task.link && (() => {
              const urls = task.link!.split('\n').map((u: string) => u.trim()).filter((u: string) => u.length > 0);
              const hasLinkedRecords = linkedRecords && linkedRecords.length > 0;
              return (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    if (task.id === DUTY_LOG_TASK_ID) {
                      onOpenDutyLogModal?.(urls);
                      return;
                    }
                    if (hasLinkedRecords && onCopyRecord && setShowRecordPicker) {
                      if (linkedRecords!.length === 1) {
                        onCopyRecord(linkedRecords![0], urls);
                      } else {
                        setShowRecordPicker({ urls });
                      }
                    } else {
                      for (let i = urls.length - 1; i >= 1; i--) {
                        const url = urls[i];
                        setTimeout(() => {
                          window.open(url, '_blank');
                        }, (urls.length - i) * 300);
                      }
                      setTimeout(() => {
                        window.open(urls[0], '_blank');
                      }, urls.length * 300);
                    }
                    if (!isChecked && onToggle && task.id !== DUTY_LOG_TASK_ID) {
                      setJustChecked(true);
                      setTimeout(() => setJustChecked(false), 1500);
                      onToggle();
                    }
                  }}
                  className={`p-1.5 rounded-md transition-colors ${hasLinkedRecords ? 'text-gray-400 hover:text-teal-600 hover:bg-teal-50' : 'text-gray-400 hover:text-blue-600 hover:bg-blue-50'}`}
                  title={hasLinkedRecords ? '複製紀錄並開啟連結' : (urls.length > 1 ? `開啟 ${urls.length} 個連結` : '開啟連結')}
                >
                  <ExternalLink size={16} />
                </button>
              );
            })()}
          </div>
        )}

        {/* Notes popup modal */}
        {showNotes && task.notes && ReactDOM.createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" onClick={() => setShowNotes(false)}>
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
            <div
              className="relative bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[80vh] overflow-y-auto animate-in zoom-in-95 duration-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sticky top-0 bg-white border-b border-gray-100 px-5 py-3 flex items-center justify-between rounded-t-2xl">
                <div className="flex items-center gap-2">
                  <Info size={16} className="text-amber-500" />
                  <span className="font-bold text-gray-800 text-sm">{task.label}</span>
                </div>
                <button onClick={() => setShowNotes(false)} className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors">
                  <X size={18} />
                </button>
              </div>
              <div className="px-5 py-4 text-gray-700 text-sm leading-relaxed">
                <RichTextDisplay html={task.notes} className="prose prose-sm" />
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
      {ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} onEdit={onEdit} onDelete={onDelete} onClose={() => setCtxMenu(null)} />}

      {/* Shared dopamine animation styles */}
      <style>{`
        .dopamine-ripple {
          position: absolute;
          left: 12px; top: 12px;
          width: 10px; height: 10px;
          border-radius: 50%;
          background: radial-gradient(circle, rgba(59,130,246,0.5), rgba(147,51,234,0.3), transparent 70%);
          animation: rippleExpand 1.2s cubic-bezier(0.25,0.46,0.45,0.94) forwards;
          pointer-events: none; z-index: 0;
        }
        @keyframes rippleExpand { 0% { transform: scale(0); opacity: 1; } 50% { opacity: 0.6; } 100% { transform: scale(50); opacity: 0; } }
        .checkbox-pop { animation: popBounce 0.6s cubic-bezier(0.34,1.56,0.64,1); }
        @keyframes popBounce { 0% { transform: scale(1); } 20% { transform: scale(1.5); } 40% { transform: scale(0.85); } 60% { transform: scale(1.2); } 80% { transform: scale(0.95); } 100% { transform: scale(1); } }
        .check-draw { animation: drawCheck 0.5s ease-out 0.1s both; }
        @keyframes drawCheck { 0% { opacity: 0; transform: scale(0) rotate(-45deg); } 50% { opacity: 1; transform: scale(1.3) rotate(5deg); } 75% { transform: scale(0.95) rotate(-2deg); } 100% { opacity: 1; transform: scale(1) rotate(0deg); } }
        .sparkle { position: absolute; width: 7px; height: 7px; border-radius: 50%; pointer-events: none; z-index: 5; }
        .sparkle-1 { background: #fbbf24; left: 18px; top: 8px; animation: sp1 1.1s cubic-bezier(0.22,0.61,0.36,1) forwards; }
        .sparkle-2 { background: #a78bfa; left: 10px; top: 6px; animation: sp2 1.0s cubic-bezier(0.22,0.61,0.36,1) 0.08s forwards; }
        .sparkle-3 { background: #34d399; left: 22px; top: 18px; animation: sp3 1.15s cubic-bezier(0.22,0.61,0.36,1) 0.15s forwards; }
        .sparkle-4 { background: #f472b6; left: 6px; top: 20px; animation: sp4 1.1s cubic-bezier(0.22,0.61,0.36,1) 0.12s forwards; }
        .sparkle-5 { background: #60a5fa; left: 26px; top: 12px; animation: sp5 1.0s cubic-bezier(0.22,0.61,0.36,1) 0.2s forwards; }
        .sparkle-6 { background: #fb923c; left: 14px; top: 24px; animation: sp6 1.05s cubic-bezier(0.22,0.61,0.36,1) 0.05s forwards; }
        @keyframes sp1 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(28px,-24px) scale(1.8); opacity: 0; } }
        @keyframes sp2 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(-22px,-28px) scale(1.5); opacity: 0; } }
        @keyframes sp3 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(30px,20px) scale(1.6); opacity: 0; } }
        @keyframes sp4 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(-24px,22px) scale(1.4); opacity: 0; } }
        @keyframes sp5 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(32px,-10px) scale(1.7); opacity: 0; } }
        @keyframes sp6 { 0% { transform: translate(0,0) scale(0); opacity: 1; } 60% { opacity: 0.8; } 100% { transform: translate(-18px,26px) scale(1.3); opacity: 0; } }
        .animate-copy-toast-in { animation: copyToastIn 0.3s ease-out; }
        @keyframes copyToastIn { 0% { opacity: 0; transform: translate(-50%, 10px); } 100% { opacity: 1; transform: translate(-50%, 0); } }
        .animate-copy-success-pop { animation: copySuccessPop 0.4s ease-out; }
        @keyframes copySuccessPop { 0% { transform: scale(0); } 60% { transform: scale(1.2); } 100% { transform: scale(1); } }
      `}</style>
    </>
  );
};

const SortableTask: React.FC<any> = (props) => {
  const isCurrentlyEditing = props.isEditing;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.task.id, disabled: !props.isEditMode || isCurrentlyEditing });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
    position: 'relative' as const,
    zIndex: isDragging ? 50 : 'auto' as any,
  };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...(isCurrentlyEditing ? {} : listeners)}>
      <EditableTask {...props} isDragging={isDragging} />
    </div>
  );
};

const EditableTask: React.FC<{
  task: any;
  sectionId: string;
  isEditMode: boolean;
  isChecked?: boolean;
  onToggle?: (linksAfterSubmit?: string[]) => void;
  isEditing: boolean;
  setEditing: () => void;
  onDelete: () => void;
  onUpdate: (upd: any) => void;
  statusConfigs?: StatusConfig[];
  onSelectStatus?: (statusId: string) => void;
  onUpdateStatuses?: (statuses: StatusConfig[]) => void;
  isHandover?: boolean;
  dragHandleProps?: any;
  isDragging?: boolean;
  workRecords?: WorkRecord[];
  onOpenDutyLogModal?: (urls?: string[]) => void;
}> = ({ task, isEditMode, isChecked, onToggle, isEditing, setEditing, onDelete, onUpdate, statusConfigs, onSelectStatus, onUpdateStatuses, isHandover, dragHandleProps, workRecords, onOpenDutyLogModal }) => {
  const currentStatus = statusConfigs?.find(s => s.id === task.statusId);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [copyToast, setCopyToast] = useState<{ title: string; content: string; urls: string[] } | null>(null);
  const [showRecordPicker, setShowRecordPicker] = useState<{ urls: string[] } | false>(false);
  const [recordSearchQuery, setRecordSearchQuery] = useState('');

  const linkedRecords = useMemo(() => {
    if (!task.linkedRecordIds?.length || !workRecords?.length) return [];
    return task.linkedRecordIds
      .map((id: string) => workRecords.find(r => r.id === id))
      .filter(Boolean) as WorkRecord[];
  }, [task.linkedRecordIds, workRecords]);

  const handleCopyRecord = useCallback(async (record: WorkRecord, pendingUrls?: string[]) => {
    try {
      await navigator.clipboard.writeText(record.content);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = record.content;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopyToast({ title: record.title, content: record.content, urls: pendingUrls || [] });
    setShowRecordPicker(false);
  }, []);

  useEffect(() => {
    if (!copyToast) return;
    if (copyToast.urls.length > 0) return; // Don't auto-dismiss when there are URLs to open
    const timer = setTimeout(() => setCopyToast(null), 2000);
    return () => clearTimeout(timer);
  }, [copyToast]);

  const recordPickerPortal = showRecordPicker && linkedRecords.length > 1
    ? ReactDOM.createPortal(
      <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" onClick={() => setShowRecordPicker(false)}>
        <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
        <div className="relative bg-white rounded-2xl shadow-2xl max-w-sm w-full animate-in zoom-in-95 duration-200" onClick={(e) => e.stopPropagation()}>
          <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Copy size={16} className="text-teal-500" />
              <span className="font-bold text-gray-800 text-sm">選擇工作紀錄</span>
            </div>
            <button onClick={() => setShowRecordPicker(false)} className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors">
              <X size={18} />
            </button>
          </div>
          <div className="p-3 space-y-1 max-h-[60vh] overflow-y-auto">
            {linkedRecords.map(record => (
              <button
                key={record.id}
                onClick={() => handleCopyRecord(record, showRecordPicker.urls)}
                className="w-full text-left px-4 py-3 rounded-xl hover:bg-teal-50 transition-colors group"
              >
                <div className="font-medium text-sm text-gray-800 group-hover:text-teal-700">{record.title}</div>
                <div className="text-xs text-gray-400 mt-1 truncate">{record.content.slice(0, 60)}{record.content.length > 60 ? '...' : ''}</div>
              </button>
            ))}
          </div>
        </div>
      </div>,
      document.body
    )
    : null;

  const copyToastPortal = copyToast
    ? ReactDOM.createPortal(
      <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" onClick={() => setCopyToast(null)}>
        <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px]" />
        <div className="relative bg-white rounded-2xl shadow-2xl max-w-sm w-full animate-in zoom-in-95 duration-200" onClick={(e) => e.stopPropagation()}>
          <div className="px-5 pt-5 pb-3 flex flex-col items-center text-center">
            <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center animate-copy-success-pop mb-3">
              <Check size={24} className="text-green-600" />
            </div>
            <div className="text-base font-bold text-gray-800">已複製到剪貼簿</div>
            <div className="text-sm text-gray-600 mt-1 font-medium">{copyToast.title}</div>
            <div className="text-xs text-gray-400 mt-1 line-clamp-2 max-w-[280px]">{copyToast.content.slice(0, 100)}{copyToast.content.length > 100 ? '...' : ''}</div>
          </div>
          <div className="px-5 pb-4 pt-2 flex flex-col gap-2">
            {copyToast.urls.length > 0 && (
              <button
                onClick={() => {
                  const urls = copyToast.urls;
                  for (let i = urls.length - 1; i >= 1; i--) {
                    const url = urls[i];
                    setTimeout(() => { window.open(url, '_blank'); }, (urls.length - i) * 300);
                  }
                  setTimeout(() => { window.open(urls[0], '_blank'); }, urls.length * 300);
                  setCopyToast(null);
                }}
                className="w-full py-2.5 bg-teal-500 hover:bg-teal-600 text-white font-bold rounded-xl transition-colors flex items-center justify-center gap-2"
              >
                <ExternalLink size={16} />
                {copyToast.urls.length > 1 ? `開啟 ${copyToast.urls.length} 個相關網站` : '開啟相關網站'}
              </button>
            )}
            <button
              onClick={() => setCopyToast(null)}
              className="w-full py-2 text-gray-500 hover:text-gray-700 font-medium rounded-xl hover:bg-gray-50 transition-colors text-sm"
            >
              關閉
            </button>
          </div>
        </div>
      </div>,
      document.body
    )
    : null;

  // ESC to cancel editing, Cmd/Ctrl+Enter to save
  useEffect(() => {
    if (!isEditing) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditing();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setEditing();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isEditing, setEditing]);

  // If we are actively editing this specific task, show the form
  if (isEditing) {
    if (isHandover) {
      return (
        <div className="p-4 rounded-xl border-2 border-indigo-400 bg-indigo-50 shadow-md animate-in zoom-in-95 duration-200">
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-bold text-indigo-600 uppercase tracking-wider">編輯交接事項</span>
              <button onClick={setEditing} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
            </div>
            <input
              className="w-full p-2.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none shadow-sm"
              value={task.label}
              onChange={(e) => onUpdate({ label: e.target.value })}
              placeholder="交接事項標題"
              autoFocus
            />
            {statusConfigs && onSelectStatus && onUpdateStatuses && (
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">狀態</span>
                <StatusDropdown
                  currentStatusId={task.statusId}
                  statusConfigs={statusConfigs}
                  onSelectStatus={onSelectStatus}
                  onUpdateStatuses={onUpdateStatuses}
                />
              </div>
            )}
            <div className="space-y-2">
              <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">說明</span>
              <RichTextEditor
                value={task.subtext || ''}
                onChange={(html) => onUpdate({ subtext: html })}
                placeholder="交接事項說明"
              />
            </div>
            <div className="flex justify-between items-center pt-2">
              <button onClick={onDelete} className="text-red-500 hover:text-red-700 p-2 hover:bg-red-50 rounded-lg transition-colors flex items-center gap-1 text-xs">
                <Trash2 size={16} /> 刪除
              </button>
              <button onClick={setEditing} className="bg-indigo-600 text-white px-5 py-2 rounded-lg text-sm font-bold flex items-center gap-1 shadow-lg hover:bg-indigo-700 active:scale-95 transition-all">
                <Check size={16} /> 儲存完成
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="p-4 rounded-xl border-2 border-blue-400 bg-blue-50 shadow-md animate-in zoom-in-95 duration-200">
        <div className="space-y-3">
          <div className="flex justify-between items-center">
            <span className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">編輯項目</span>
            <button onClick={setEditing} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
          </div>
          <input
            className="w-full p-2.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none shadow-sm"
            value={task.label}
            onChange={(e) => onUpdate({ label: e.target.value })}
            placeholder="項目名稱"
            autoFocus
          />
          <RichTextEditor
            value={task.subtext || ''}
            onChange={(html) => onUpdate({ subtext: html })}
            placeholder="摘要內容..."
          />
          <div className="flex items-center gap-2">
            <div className="relative flex-grow">
              <textarea
                className="w-full p-2.5 pl-8 text-xs border border-gray-300 rounded-lg outline-none shadow-sm min-h-[36px] resize-y"
                value={task.link || ''}
                onChange={(e) => onUpdate({ link: e.target.value })}
                placeholder="連結 URL（每行一個，可填多個）"
                rows={Math.max(1, (task.link || '').split('\n').length)}
              />
              <ExternalLink size={14} className="absolute left-2.5 top-3 text-gray-400" />
            </div>
            {!isHandover && (
              <button
                onClick={(e) => { e.stopPropagation(); onUpdate({ isHeader: !task.isHeader }); }}
                className={`px-3 py-2.5 text-[10px] font-bold rounded-lg border transition-colors ${task.isHeader ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-500 border-gray-300 hover:bg-gray-50'}`}
              >
                標頭
              </button>
            )}
          </div>
          {!isHandover && (
            <ScheduleEditor
              showOnDays={task.showOnDays}
              showInMonths={task.showInMonths}
              onUpdateDays={(days) => onUpdate({ showOnDays: days })}
              onUpdateMonths={(months) => onUpdate({ showInMonths: months })}
            />
          )}
          {isHandover && statusConfigs && onSelectStatus && onUpdateStatuses && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">狀態</span>
              <StatusDropdown
                currentStatusId={task.statusId}
                statusConfigs={statusConfigs}
                onSelectStatus={onSelectStatus}
                onUpdateStatuses={onUpdateStatuses}
              />
            </div>
          )}
          {/* 筆記內容編輯器 */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Info size={14} className="text-amber-500" />
              <span className="text-[10px] font-bold text-amber-600 uppercase tracking-wider">筆記內容</span>
            </div>
            <RichTextEditor
              value={task.notes || ''}
              onChange={(html) => onUpdate({ notes: html })}
              placeholder="輸入筆記內容，支援粗體、斜體、標題等格式"
            />
          </div>
          {workRecords && workRecords.length > 0 && (() => {
            const query = recordSearchQuery.trim().toLowerCase();
            const filteredRecords = query
              ? workRecords.filter(r => r.title.toLowerCase().includes(query))
              : workRecords;
            return (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Copy size={14} className="text-teal-500" />
                  <span className="text-[10px] font-bold text-teal-600 uppercase tracking-wider">連結工作紀錄</span>
                </div>
                {/* Search input for records */}
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={recordSearchQuery}
                    onChange={(e) => setRecordSearchQuery(e.target.value)}
                    placeholder="搜尋工作記錄名稱…"
                    className="w-full pl-8 pr-7 py-1.5 text-xs border border-teal-200 rounded-lg bg-white focus:ring-2 focus:ring-teal-400 focus:border-transparent outline-none shadow-sm transition-all placeholder:text-gray-400"
                  />
                  {recordSearchQuery && (
                    <button
                      onClick={() => setRecordSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-600 rounded transition-colors"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="max-h-[160px] overflow-y-auto border border-teal-200 rounded-lg bg-teal-50/30 p-2 space-y-1">
                  {filteredRecords.length === 0 ? (
                    <div className="text-center py-3 text-xs text-gray-400 italic">找不到符合的記錄</div>
                  ) : (
                    filteredRecords.map(record => {
                      const isLinked = task.linkedRecordIds?.includes(record.id) || false;
                      return (
                        <label key={record.id} className={`flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors ${isLinked ? 'bg-teal-100' : 'hover:bg-teal-50'}`}>
                          <input
                            type="checkbox"
                            checked={isLinked}
                            onChange={() => {
                              const current = task.linkedRecordIds || [];
                              const next = isLinked
                                ? current.filter((id: string) => id !== record.id)
                                : [...current, record.id];
                              onUpdate({ linkedRecordIds: next.length > 0 ? next : undefined });
                            }}
                            className="accent-teal-600 w-4 h-4"
                          />
                          <span className="text-xs text-gray-700 truncate">{record.title}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
          <div className="flex justify-between items-center pt-2">
            <button onClick={onDelete} className="text-red-500 hover:text-red-700 p-2 hover:bg-red-50 rounded-lg transition-colors flex items-center gap-1 text-xs">
              <Trash2 size={16} /> 刪除
            </button>
            <button onClick={setEditing} className="bg-blue-600 text-white px-5 py-2 rounded-lg text-sm font-bold flex items-center gap-1 shadow-lg hover:bg-blue-700 active:scale-95 transition-all">
              <Check size={16} /> 儲存完成
            </button>
          </div>
        </div>
      </div>
    );
  }

  // If global edit mode is on, show checkbox + edit buttons together
  if (isEditMode && !isHandover) {
    if (task.isHeader) {
      return (
        <HeaderWithContextMenu
          task={task}
          dragHandleProps={dragHandleProps}
          onEdit={setEditing}
          onDelete={onDelete}
        />
      );
    }
    return (
      <>
        <EditModeTask
          task={task}
          isChecked={isChecked}
          onToggle={onToggle}
          dragHandleProps={dragHandleProps}
          onEdit={setEditing}
          onDelete={onDelete}
          linkedRecords={linkedRecords}
          onCopyRecord={handleCopyRecord}
          showRecordPicker={showRecordPicker}
          setShowRecordPicker={setShowRecordPicker}
          onOpenDutyLogModal={onOpenDutyLogModal}
        />
        {recordPickerPortal}
        {copyToastPortal}
      </>
    );
  }

  // Normal view for handover items
  if (isHandover) {
    return (
      <>
        <div {...dragHandleProps} className="flex flex-col p-4 bg-white rounded-xl border border-gray-100 shadow-sm hover:shadow-md transition-all group relative md:cursor-grab md:active:cursor-grabbing md:touch-none"
          onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY }); }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex-grow min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                {statusConfigs && onSelectStatus && onUpdateStatuses ? (
                  <StatusDropdown
                    currentStatusId={task.statusId}
                    statusConfigs={statusConfigs}
                    onSelectStatus={onSelectStatus}
                    onUpdateStatuses={onUpdateStatuses}
                  />
                ) : (
                  <span className="text-[11px] px-3 py-1.5 rounded-full font-bold text-white shrink-0" style={{ backgroundColor: currentStatus?.color || '#94a3b8' }}>
                    {currentStatus?.label || '無狀態'}
                  </span>
                )}
                <div className="text-base font-bold text-gray-800 leading-tight truncate">{task.label}</div>
              </div>
              {task.subtext && (
                <div className="hidden group-hover:block mt-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500 leading-relaxed">
                  <RichTextDisplay html={task.subtext} />
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1 items-end">
              <button
                onClick={setEditing}
                className="p-1.5 text-gray-300 hover:text-blue-500 hover:bg-blue-50 rounded-lg transition-all opacity-0 group-hover:opacity-100"
                title="編輯交接事項"
              >
                <Edit2 size={14} />
              </button>
            </div>
          </div>
        </div>
        {ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} onEdit={setEditing} onDelete={onDelete} onClose={() => setCtxMenu(null)} />}
      </>
    );
  }

  // Normal view for standard tasks
  return <CheckboxItem task={task} isChecked={isChecked!} onToggle={onToggle!} />;
};

// --- Hidden Tasks Modal (排程外項目) ---
type HiddenTasksModalProps = {
  isOpen: boolean;
  onClose: () => void;
  entries: { task: TaskItem; sectionId: string; sectionTitle: string }[];
  onUpdateTask: (taskId: string, sectionId: string, updates: Partial<TaskItem>) => void;
  onDeleteTask: (taskId: string, sectionId: string) => void;
};

const HiddenTasksModal: React.FC<HiddenTasksModalProps> = ({ isOpen, onClose, entries, onUpdateTask, onDeleteTask }) => {
  if (!isOpen) return null;

  const grouped = entries.reduce<Record<string, { sectionTitle: string; tasks: { task: TaskItem; sectionId: string }[] }>>((acc, e) => {
    if (!acc[e.sectionId]) acc[e.sectionId] = { sectionTitle: e.sectionTitle, tasks: [] };
    acc[e.sectionId].tasks.push({ task: e.task, sectionId: e.sectionId });
    return acc;
  }, {});

  const todayDay = new Date().getDay();
  const todayMonth = new Date().getMonth() + 1;
  const dayLabels = ['日', '一', '二', '三', '四', '五', '六'];

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="bg-purple-600 px-5 py-4 text-white flex justify-between items-center">
          <div className="flex items-center gap-2">
            <CalendarOff size={18} />
            <h2 className="text-lg font-bold">排程外項目</h2>
            <span className="text-xs opacity-80">
              今日 週{dayLabels[todayDay]}・{todayMonth}月
            </span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-white/20 rounded-lg transition-colors">
            <X size={18} />
          </button>
        </div>
        <div className="px-5 py-3 bg-purple-50 border-b border-purple-100 text-xs text-purple-700">
          以下任務因「顯示排程」設定，今天不會出現在主畫面。可在此編輯排程、重新命名或刪除。
        </div>
        <div className="flex-grow overflow-y-auto p-5 space-y-5">
          {entries.length === 0 ? (
            <div className="text-center py-12 text-gray-400 text-sm italic">
              目前沒有被排程隱藏的項目
            </div>
          ) : (
            Object.entries(grouped).map(([sectionId, group]) => (
              <div key={sectionId}>
                <div className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                  {group.sectionTitle}
                  <span className="text-gray-300 font-normal">（{group.tasks.length}）</span>
                </div>
                <div className="space-y-2">
                  {group.tasks.map(({ task, sectionId }) => (
                    <HiddenTaskRow
                      key={task.id}
                      task={task}
                      onUpdate={(updates) => onUpdateTask(task.id, sectionId, updates)}
                      onDelete={() => {
                        if (window.confirm(`確定要刪除「${task.label}」？`)) {
                          onDeleteTask(task.id, sectionId);
                        }
                      }}
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

const HiddenTaskRow: React.FC<{
  task: TaskItem;
  onUpdate: (updates: Partial<TaskItem>) => void;
  onDelete: () => void;
}> = ({ task, onUpdate, onDelete }) => {
  const [label, setLabel] = useState(task.label);
  const dayLabels = ['日', '一', '二', '三', '四', '五', '六'];

  return (
    <div className="border border-gray-200 rounded-lg p-3 bg-white hover:border-purple-200 transition-colors">
      <div className="flex items-start gap-2 mb-2">
        <input
          type="text"
          value={label}
          onChange={e => setLabel(e.target.value)}
          onBlur={() => { if (label !== task.label) onUpdate({ label }); }}
          className="flex-grow text-sm font-medium text-gray-800 border-b border-transparent hover:border-gray-200 focus:border-purple-400 focus:outline-none px-1 py-0.5"
        />
        <button
          onClick={onDelete}
          className="flex-shrink-0 text-gray-300 hover:text-red-500 p-1 rounded hover:bg-red-50 transition-colors"
          title="刪除"
        >
          <Trash2 size={14} />
        </button>
      </div>
      <div className="flex flex-wrap gap-1 mb-2 text-[10px]">
        {task.showOnDays?.length ? (
          <span className="px-1.5 py-0.5 bg-blue-50 text-blue-600 rounded">
            每週{task.showOnDays.map(d => dayLabels[d]).join('、')}
          </span>
        ) : null}
        {task.showInMonths?.length ? (
          <span className="px-1.5 py-0.5 bg-green-50 text-green-600 rounded">
            {task.showInMonths.join('、')}月
          </span>
        ) : null}
      </div>
      <ScheduleEditor
        showOnDays={task.showOnDays}
        showInMonths={task.showInMonths}
        onUpdateDays={(days) => onUpdate({ showOnDays: days })}
        onUpdateMonths={(months) => onUpdate({ showInMonths: months })}
      />
    </div>
  );
};

export default App;
