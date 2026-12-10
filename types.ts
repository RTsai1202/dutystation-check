
export interface TaskItem {
  id: string;
  label: string;
  link?: string;
  subtext?: string;
  notes?: string;        // Markdown 筆記內容
  linkedRecordIds?: string[];  // 連結的工作紀錄 ID 陣列
  isHeader?: boolean;
  showOnDays?: number[];    // 0-6 (Sunday-Saturday)
  showInMonths?: number[];  // 1-12 (January-December)
}

export interface StatusConfig {
  id: string;
  label: string;
  color: string;
  isDone?: boolean;
}

export interface HandoverItem extends TaskItem {
  statusId: string;
}

export interface ShiftSection {
  id: string;
  title: string;
  timeRange: string;
  colorClass: string;
  tasks: TaskItem[];
}

export interface TrashedItem extends HandoverItem {
  trashedAt: number; // Unix milliseconds timestamp
}

export interface WorkRecordGroup {
  id: string;
  title: string;
}

export interface WorkRecord {
  id: string;
  title: string;
  content: string;
  link?: string;   // 選填連結，複製後提示前往
  groupId?: string; // 所屬群組 ID，undefined 表示「未分類」
}

export interface DutyLogEquipmentCounts {
  vehicleRadio: number;
  fixedRadio: number;
  portableRadio: number;
  vehicle: number;
  motorcycle: number;
  satellitePhone: number;
  tablet: number;
}

export interface DutyLogTemplates {
  line1: string;
  line2: string;
  incidents: string;
  equipment: string;
}

export interface DutyLogConfig {
  templates: DutyLogTemplates;
  equipmentCounts: DutyLogEquipmentCounts;
}

export interface AppState {
  checkedItems: Record<string, boolean>;
  handoverItems: HandoverItem[];
  statusConfigs: StatusConfig[];
  lastUpdated: number;
}

export type RadioCategory = 'vehicle' | 'portable' | 'fixed';
export type RadioStatus = 'in' | 'out' | 'lent';

export interface RadioItem {
  id: string;
  category: RadioCategory;
  code: string;   // 車輛代號，例如 11 車
  plate: string;  // 車牌，手提台與固定台可留空
  status: RadioStatus;
  note: string;
  radioCount?: number; // 車輛才有：這台車裝了幾台車裝台，預設 1
  linkedVehicleId?: string; // 手提台才有：隨哪台車出勤、回隊
  lane?: number; // 手提台才有：排在第幾欄（0 起算）
}

export interface RadioLogEntry {
  id: string;
  at: number; // Unix milliseconds
  itemId: string;
  category: RadioCategory;
  code: string;
  from: RadioStatus;
  to: RadioStatus;
}
