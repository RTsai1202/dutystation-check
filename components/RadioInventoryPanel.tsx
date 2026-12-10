import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Check, Edit2, GripVertical, History, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { WalkieTalkieIcon } from './WalkieTalkieIcon';
import { RadioCategory, RadioItem, RadioLogEntry, RadioStatus } from '../types';
import {
  countRadios,
  countVehicles,
  clampRadioCount,
  radioCountOf,
  insertRadioItem,
  moveRadioItem,
  moveRadioItemToCategory,
  radioAwayLines,
  radioDisplayName,
  removeRadioItem,
  setLinkedVehicle,
  RADIO_CATEGORIES,
  RADIO_STATUSES,
  radioCategoryLabel,
  radioStatusLabel,
  resetAllInStation,
  setRadioStatus,
} from '../radioInventory';

type TextField = 'code' | 'plate' | 'note';
type EditState = { id: string; field: TextField | 'row' };
type Draft = Record<TextField, string>;
type MenuState = { x: number; y: number; category: RadioCategory; itemId?: string; confirmDelete?: boolean };

const STATUS_ACTIVE: Record<RadioStatus, string> = {
  in: 'bg-green-600 text-white',
  out: 'bg-red-600 text-white',
  lent: 'bg-amber-500 text-white',
};

const STATUS_TEXT: Record<RadioStatus, string> = {
  in: 'text-green-700',
  out: 'text-red-600',
  lent: 'text-amber-600',
};

const formatTime = (at: number) => new Date(at).toLocaleString('zh-TW', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

const RadioInventoryPanel: React.FC<{
  items: RadioItem[];
  log: RadioLogEntry[];
  onChange: (items: RadioItem[], logEntries?: RadioLogEntry[]) => void;
  onClose?: () => void;
}> = ({ items, log, onChange, onClose }) => {
  const [edit, setEdit] = useState<EditState | null>(null);
  const [draft, setDraft] = useState<Draft>({ code: '', plate: '', note: '' });
  const [newId, setNewId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [showLog, setShowLog] = useState(false);

  // 依類別排好，畫面順序與拖曳順序一致
  const ordered = useMemo(
    () => RADIO_CATEGORIES.flatMap(c => items.filter(item => item.category === c.id)),
    [items],
  );
  const counts = useMemo(() => countRadios(items), [items]);
  const vehicleCounts = useMemo(() => countVehicles(items), [items]);
  const vehicles = useMemo(() => ordered.filter(item => item.category === 'vehicle'), [ordered]);
  const awayLines = useMemo(() => radioAwayLines(ordered), [ordered]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  const startEdit = (item: RadioItem, field: EditState['field']) => {
    setDraft({ code: item.code, plate: item.plate, note: item.note });
    setEdit({ id: item.id, field });
  };

  const removeItem = (id: string) => {
    onChange(removeRadioItem(ordered, id));
    if (edit?.id === id) setEdit(null);
    if (newId === id) setNewId(null);
  };

  // 套用編輯中的內容；新增後沒填任何欄位就移除
  const applyDraft = (list: RadioItem[]): RadioItem[] => {
    if (!edit) return list;
    const next = { code: draft.code.trim(), plate: draft.plate.trim(), note: draft.note.trim() };
    if (edit.id === newId && !next.code && !next.plate && !next.note) {
      return list.filter(item => item.id !== edit.id);
    }
    return list.map(item => item.id === edit.id ? { ...item, ...next } : item);
  };

  const commitEdit = () => {
    if (!edit) return;
    onChange(applyDraft(ordered));
    setEdit(null);
    setNewId(null);
  };

  const cancelEdit = () => {
    if (edit && edit.id === newId) {
      removeItem(edit.id);
      return;
    }
    setEdit(null);
  };

  const addItem = (category: RadioCategory, afterId?: string) => {
    const base = applyDraft(ordered);
    const item: RadioItem = { id: `radio_${Date.now()}`, category, code: '', plate: '', status: 'in', note: '' };
    if (category === 'vehicle') item.radioCount = 1;
    onChange(insertRadioItem(base, item, afterId && base.some(i => i.id === afterId) ? afterId : undefined));
    setNewId(item.id);
    setDraft({ code: '', plate: '', note: '' });
    setEdit({ id: item.id, field: 'row' });
  };

  const changeRadioCount = (id: string, delta: number) => {
    onChange(ordered.map(item => item.id === id ? { ...item, radioCount: clampRadioCount(radioCountOf(item) + delta) } : item));
  };

  const changeStatus = (id: string, status: RadioStatus) => {
    const result = setRadioStatus(ordered, id, status);
    if (result.entries.length) onChange(result.items, result.entries);
  };

  const handleReset = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    const result = resetAllInStation(ordered);
    onChange(result.items, result.entries);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const overId = String(over.id);
    if (overId.startsWith(COLUMN_PREFIX)) {
      onChange(moveRadioItemToCategory(ordered, String(active.id), overId.slice(COLUMN_PREFIX.length) as RadioCategory));
      return;
    }
    onChange(moveRadioItem(ordered, String(active.id), overId));
  };

  const openMenu = (e: React.MouseEvent, category: RadioCategory, itemId?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, category, itemId });
  };

  const summary: Array<{ label: string; inStation: number; total: number }> = [
    { label: '車輛', ...vehicleCounts },
    { label: '車裝台', ...counts.vehicle },
    { label: '手提台', ...counts.portable },
    { label: '固定台', ...counts.fixed },
  ];

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-50 shadow-2xl">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-slate-800 px-5 py-3 text-white">
        <div className="flex items-center gap-2">
          <WalkieTalkieIcon size={20} className="text-sky-300" />
          <h2 className="text-lg font-bold">無線電清點</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowLog(v => !v)}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors hover:bg-white/30 ${showLog ? 'bg-white/30' : 'bg-white/20'}`}
          >
            <History size={14} /> 異動紀錄
          </button>
          <button
            onClick={handleReset}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${confirmReset ? 'bg-green-500 hover:bg-green-600' : 'bg-white/20 hover:bg-white/30'}`}
          >
            <RotateCcw size={14} /> {confirmReset ? '確定全部在隊並清空備註？' : '全部恢復在隊'}
          </button>
          {onClose && (
            <button onClick={onClose} className="rounded-lg p-1.5 text-white/70 hover:bg-white/20 hover:text-white" title="關閉">
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-gray-200 bg-white px-5 py-3 md:grid-cols-4 xl:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.8fr)]">
        {summary.map(s => (
          <div key={s.label} className="rounded-xl bg-slate-100 px-4 py-2">
            <div className="text-xs font-bold text-slate-500">{s.label}</div>
            <div className="text-2xl font-extrabold text-slate-900">
              {s.inStation}<span className="ml-1 text-base font-bold text-slate-400">/ {s.total}</span>
            </div>
          </div>
        ))}
        <div className={`col-span-2 rounded-xl px-4 py-2 md:col-span-4 xl:col-span-1 ${awayLines.length ? 'bg-orange-50' : 'bg-green-50'}`}>
          <div className="text-xs font-bold text-slate-500">不在隊</div>
          {awayLines.length === 0 ? (
            <div className="text-sm font-bold text-green-700">全部在隊</div>
          ) : (
            <ul className="max-h-20 overflow-y-auto text-sm font-bold leading-6 text-orange-800">
              {awayLines.map(line => <li key={line}>{line}</li>)}
            </ul>
          )}
        </div>
      </div>

      {showLog && (
        <div className="shrink-0 border-b border-gray-200 bg-white px-5 py-3">
          {log.length === 0 ? (
            <div className="py-2 text-center text-sm text-gray-400">近 30 天沒有狀態異動</div>
          ) : (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
              {log.map(entry => (
                <li key={entry.id} className="flex gap-3 text-gray-600">
                  <span className="w-24 shrink-0 font-mono text-xs leading-5 text-gray-400">{formatTime(entry.at)}</span>
                  <span className="w-32 shrink-0 truncate font-bold text-gray-800">
                    {entry.code || '未命名'}
                    <span className="ml-1 text-xs font-normal text-gray-400">{radioCategoryLabel(entry.category)}</span>
                  </span>
                  <span>
                    <span className={STATUS_TEXT[entry.from]}>{radioStatusLabel(entry.from)}</span>
                    <span className="mx-1.5 text-gray-300">→</span>
                    <span className={`font-bold ${STATUS_TEXT[entry.to]}`}>{radioStatusLabel(entry.to)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto p-4 lg:grid-cols-[1.25fr_1fr_0.8fr] lg:overflow-hidden">
          {RADIO_CATEGORIES.map(category => {
            const cards = ordered.filter(item => item.category === category.id);
            const count = counts[category.id];
            return (
              <RadioColumn key={category.id} category={category.id}>
                <div
                  className="flex shrink-0 items-center justify-between bg-indigo-50 px-3 py-2"
                  onContextMenu={(e) => openMenu(e, category.id)}
                >
                  <span className="font-bold text-indigo-900">
                    {category.label}
                    <span className="ml-2 text-xs font-bold text-indigo-500">
                      {category.id === 'vehicle' ? (
                        <>在隊 {vehicleCounts.inStation}/{vehicleCounts.total}<span className="ml-2">車裝台 {count.inStation}/{count.total}</span></>
                      ) : (
                        <>在隊 {count.inStation}/{count.total}</>
                      )}
                    </span>
                  </span>
                  <button
                    onClick={() => addItem(category.id)}
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-indigo-600 hover:bg-indigo-100"
                  >
                    <Plus size={14} /> 新增
                  </button>
                </div>
                <div className="min-h-[60px] lg:flex-1 lg:overflow-y-auto" onContextMenu={(e) => openMenu(e, category.id)}>
                  <SortableContext items={cards.map(item => item.id)} strategy={verticalListSortingStrategy}>
                    {cards.map(item => (
                      <RadioCard
                        key={item.id}
                        item={item}
                        vehicles={vehicles}
                        edit={edit?.id === item.id ? edit.field : null}
                        draft={draft}
                        onDraftChange={setDraft}
                        onStartEdit={(field) => startEdit(item, field)}
                        onCommit={commitEdit}
                        onCancel={cancelEdit}
                        onStatus={(status) => changeStatus(item.id, status)}
                        onRadioCount={(delta) => changeRadioCount(item.id, delta)}
                        onLink={(vehicleId) => onChange(setLinkedVehicle(ordered, item.id, vehicleId))}
                        onContextMenu={(e) => openMenu(e, item.category, item.id)}
                      />
                    ))}
                  </SortableContext>
                </div>
              </RadioColumn>
            );
          })}
        </div>
      </DndContext>

      {menu && (
        <RadioContextMenu
          menu={menu}
          onClose={() => setMenu(null)}
          onAdd={() => { addItem(menu.category, menu.itemId); setMenu(null); }}
          onEdit={menu.itemId ? () => {
            const target = ordered.find(item => item.id === menu.itemId);
            if (target) startEdit(target, 'row');
            setMenu(null);
          } : undefined}
          onDelete={menu.itemId ? () => {
            if (!menu.confirmDelete) {
              setMenu({ ...menu, confirmDelete: true });
              return;
            }
            removeItem(menu.itemId!);
            setMenu(null);
          } : undefined}
        />
      )}
    </section>
  );
};

const COLUMN_PREFIX = 'column:';

// 每一欄也是放置區，拖到空白處就移到該類別最後
const RadioColumn: React.FC<{ category: RadioCategory; children: React.ReactNode }> = ({ category, children }) => {
  const { setNodeRef, isOver } = useDroppable({ id: `${COLUMN_PREFIX}${category}` });
  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col rounded-xl border bg-white lg:min-h-0 lg:overflow-hidden ${isOver ? 'border-blue-400 ring-2 ring-blue-100' : 'border-gray-200'}`}
    >
      {children}
    </div>
  );
};

const RadioCard: React.FC<{
  item: RadioItem;
  vehicles: RadioItem[];
  edit: EditState['field'] | null;
  draft: Draft;
  onDraftChange: (draft: Draft) => void;
  onStartEdit: (field: EditState['field']) => void;
  onCommit: () => void;
  onCancel: () => void;
  onStatus: (status: RadioStatus) => void;
  onRadioCount: (delta: number) => void;
  onLink: (vehicleId: string | null) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}> = ({ item, vehicles, edit, draft, onDraftChange, onStartEdit, onCommit, onCancel, onStatus, onRadioCount, onLink, onContextMenu }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    position: 'relative',
    zIndex: isDragging ? 10 : undefined,
  };

  const isEditing = (field: TextField) => edit === 'row' || edit === field;

  const renderCell = (field: TextField, placeholder: string, extraClass = '') => {
    if (isEditing(field)) {
      return (
        <input
          autoFocus={edit === field || (edit === 'row' && field === 'code')}
          value={draft[field]}
          placeholder={placeholder}
          onChange={(e) => onDraftChange({ ...draft, [field]: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onCommit(); }
            if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          }}
          onFocus={(e) => e.currentTarget.select()}
          className={`w-full min-w-0 rounded-md border border-blue-400 px-2 py-0.5 text-sm outline-none ring-2 ring-blue-100 ${extraClass}`}
        />
      );
    }
    const value = item[field];
    return (
      <div
        onDoubleClick={() => onStartEdit(field)}
        className={`cursor-text select-none truncate rounded-md px-1.5 hover:bg-gray-100 ${field === 'note' ? 'min-h-[18px]' : 'min-h-[26px] py-0.5'} ${extraClass}`}
        title={value || undefined}
      >
        {value || (field === 'code'
          ? <span className="font-normal text-gray-300">未命名</span>
          : field === 'note'
            ? <span className="invisible text-gray-300 group-hover:visible">備註</span>
            : '')}
      </div>
    );
  };

  const n = radioCountOf(item);
  const linkedVehicle = vehicles.find(v => v.id === item.linkedVehicleId);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group border-b border-gray-100 px-2 py-1 ${isDragging ? 'bg-blue-50 shadow-lg' : edit ? 'bg-blue-50/40' : 'bg-white hover:bg-gray-50/70'}`}
      onContextMenu={onContextMenu}
      onBlur={(e) => {
        if (edit && !e.currentTarget.contains(e.relatedTarget as Node | null)) onCommit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <button
          {...attributes}
          {...listeners}
          className="shrink-0 cursor-grab touch-none rounded p-0.5 text-gray-300 hover:bg-gray-100 hover:text-gray-500 active:cursor-grabbing"
          aria-label="拖曳排序"
        >
          <GripVertical size={15} />
        </button>
        <div className="w-24 shrink-0">{renderCell('code', '代號', 'font-bold text-gray-900')}</div>
        {item.category === 'vehicle' && (
          <>
            <div className="w-24 shrink-0">{renderCell('plate', '車牌', 'font-mono text-xs leading-[22px] text-gray-500')}</div>
            <div className={`inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-gray-300 bg-white ${item.status === 'in' ? '' : 'opacity-40'}`} title="車裝台數量">
              <button onClick={() => onRadioCount(-1)} disabled={n <= 0} className="h-6 w-5 font-bold text-gray-500 hover:bg-gray-100 disabled:text-gray-200" aria-label="減少車裝台">−</button>
              <span className={`min-w-[20px] text-center text-sm font-bold ${n ? 'text-gray-900' : 'text-gray-300'}`}>{n}</span>
              <button onClick={() => onRadioCount(1)} className="h-6 w-5 font-bold text-gray-500 hover:bg-gray-100" aria-label="增加車裝台">＋</button>
            </div>
          </>
        )}
        {item.category === 'portable' && (
          <select
            value={linkedVehicle?.id || ''}
            onChange={(e) => onLink(e.target.value || null)}
            className={`w-24 shrink-0 rounded-md border px-1 py-0.5 text-xs font-bold outline-none focus:border-blue-400 ${linkedVehicle ? 'border-sky-300 bg-sky-50 text-sky-800' : 'border-gray-200 bg-white text-gray-400'}`}
            title="隨哪台車出勤、回隊"
          >
            <option value="">不隨車</option>
            {vehicles.map(v => <option key={v.id} value={v.id}>隨 {radioDisplayName(v)}</option>)}
          </select>
        )}
        <div className="ml-auto inline-flex shrink-0 overflow-hidden rounded-lg border border-gray-300">
          {RADIO_STATUSES.map(status => (
            <button
              key={status.id}
              onClick={() => onStatus(status.id)}
              className={`border-r border-gray-200 px-2.5 py-0.5 text-xs font-bold transition-colors last:border-r-0 ${item.status === status.id ? STATUS_ACTIVE[status.id] : 'bg-white text-gray-500 hover:bg-gray-100'}`}
            >
              {status.label}
            </button>
          ))}
        </div>
        {edit ? (
          <div className="flex shrink-0 gap-0.5">
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCommit} className="rounded p-1 text-green-600 hover:bg-green-50" title="完成">
              <Check size={15} />
            </button>
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCancel} className="rounded p-1 text-gray-400 hover:bg-gray-100" title="取消">
              <X size={15} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => onStartEdit('row')}
            className="shrink-0 rounded p-1 text-gray-300 hover:bg-blue-50 hover:text-blue-600 group-hover:text-gray-500"
            title="編輯"
          >
            <Edit2 size={13} />
          </button>
        )}
      </div>
      <div className="pl-6">{renderCell('note', '備註', 'text-xs leading-[18px] text-gray-600')}</div>
    </div>
  );
};

const RadioContextMenu: React.FC<{
  menu: MenuState;
  onClose: () => void;
  onAdd: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}> = ({ menu, onClose, onAdd, onEdit, onDelete }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('scroll', onClose, true);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('scroll', onClose, true);
      document.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);

  const style: React.CSSProperties = {
    position: 'fixed',
    left: Math.min(menu.x, window.innerWidth - 180),
    top: Math.min(menu.y, window.innerHeight - 150),
    zIndex: 10050,
  };
  const itemClass = 'flex w-full items-center gap-2.5 px-4 py-2.5 text-sm transition-colors';

  return ReactDOM.createPortal(
    <div ref={ref} style={style} className="min-w-[160px] rounded-xl border border-gray-200 bg-white py-1.5 shadow-2xl" onContextMenu={(e) => e.preventDefault()}>
      <button onClick={onAdd} className={`${itemClass} text-gray-700 hover:bg-blue-50 hover:text-blue-600`}>
        <Plus size={14} /> {menu.itemId ? '在下方新增' : `新增${radioCategoryLabel(menu.category)}`}
      </button>
      {onEdit && (
        <button onClick={onEdit} className={`${itemClass} text-gray-700 hover:bg-blue-50 hover:text-blue-600`}>
          <Edit2 size={14} /> 編輯
        </button>
      )}
      {onDelete && (
        <>
          <div className="mx-2 border-t border-gray-100" />
          <button
            onClick={onDelete}
            className={`${itemClass} ${menu.confirmDelete ? 'bg-red-500 font-bold text-white hover:bg-red-600' : 'text-red-500 hover:bg-red-50 hover:text-red-600'}`}
          >
            <Trash2 size={14} /> {menu.confirmDelete ? '確定刪除' : '刪除'}
          </button>
        </>
      )}
    </div>,
    document.body,
  );
};

export default RadioInventoryPanel;
