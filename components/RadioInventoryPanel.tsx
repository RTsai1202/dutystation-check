import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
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
    onChange(ordered.filter(item => item.id !== id));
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
    onChange(moveRadioItem(ordered, String(active.id), String(over.id)));
  };

  const openMenu = (e: React.MouseEvent, category: RadioCategory, itemId?: string) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, category, itemId });
  };

  return (
    <section className="overflow-hidden rounded-xl border-2 border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-800 px-5 py-3 text-white">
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

      <div className="overflow-x-auto">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={ordered.map(item => item.id)} strategy={verticalListSortingStrategy}>
            <table className="w-full min-w-[780px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50 text-left text-xs font-bold text-gray-500">
                  <th className="w-8" />
                  <th className="w-28 px-2 py-2">車輛代號</th>
                  <th className="w-32 px-2 py-2">車牌</th>
                  <th className="w-[92px] px-2 py-2">車裝台</th>
                  <th className="w-[184px] px-2 py-2">狀態</th>
                  <th className="px-2 py-2">備註</th>
                  <th className="w-12" />
                </tr>
              </thead>
              {RADIO_CATEGORIES.map(category => {
                const rows = ordered.filter(item => item.category === category.id);
                const count = counts[category.id];
                return (
                  <tbody key={category.id}>
                    <tr className="bg-indigo-50" onContextMenu={(e) => openMenu(e, category.id)}>
                      <td colSpan={7} className="px-3 py-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-indigo-900">
                            {category.label}
                            <span className="ml-3 text-xs font-bold text-indigo-500">
                              {category.id === 'vehicle' ? (
                                <>
                                  在隊 <span className="text-base text-indigo-900">{vehicleCounts.inStation}</span> / {vehicleCounts.total}
                                  <span className="ml-3">車裝台 <span className="text-base text-indigo-900">{count.inStation}</span> / {count.total}</span>
                                </>
                              ) : (
                                <>在隊 <span className="text-base text-indigo-900">{count.inStation}</span> / {count.total}</>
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
                      </td>
                    </tr>
                    {rows.map(item => (
                      <RadioRow
                        key={item.id}
                        item={item}
                        edit={edit?.id === item.id ? edit.field : null}
                        draft={draft}
                        onDraftChange={setDraft}
                        onStartEdit={(field) => startEdit(item, field)}
                        onCommit={commitEdit}
                        onCancel={cancelEdit}
                        onStatus={(status) => changeStatus(item.id, status)}
                        onRadioCount={(delta) => changeRadioCount(item.id, delta)}
                        onContextMenu={(e) => openMenu(e, item.category, item.id)}
                      />
                    ))}
                  </tbody>
                );
              })}
            </table>
          </SortableContext>
        </DndContext>
      </div>

      {showLog && (
        <div className="border-t border-gray-200 bg-gray-50 px-5 py-3">
          {log.length === 0 ? (
            <div className="py-3 text-center text-sm text-gray-400">近 30 天沒有狀態異動</div>
          ) : (
            <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
              {log.map(entry => (
                <li key={entry.id} className="flex gap-3 text-gray-600">
                  <span className="w-24 shrink-0 font-mono text-xs leading-5 text-gray-400">{formatTime(entry.at)}</span>
                  <span className="w-28 shrink-0 truncate font-bold text-gray-800">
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

const RadioRow: React.FC<{
  item: RadioItem;
  edit: EditState['field'] | null;
  draft: Draft;
  onDraftChange: (draft: Draft) => void;
  onStartEdit: (field: EditState['field']) => void;
  onCommit: () => void;
  onCancel: () => void;
  onStatus: (status: RadioStatus) => void;
  onRadioCount: (delta: number) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}> = ({ item, edit, draft, onDraftChange, onStartEdit, onCommit, onCancel, onStatus, onRadioCount, onContextMenu }) => {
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
          className="w-full rounded-md border border-blue-400 px-2 py-1 text-sm outline-none ring-2 ring-blue-100"
        />
      );
    }
    const value = item[field];
    return (
      <div
        onDoubleClick={() => onStartEdit(field)}
        className={`min-h-[30px] cursor-text select-none truncate rounded-md px-2 py-1 hover:bg-gray-100 ${extraClass}`}
        title={value || undefined}
      >
        {value || (field === 'code' ? <span className="font-normal text-gray-300">未命名</span> : '')}
      </div>
    );
  };

  return (
    <tr
      ref={setNodeRef}
      style={style}
      className={`group border-b border-gray-100 ${isDragging ? 'bg-blue-50 shadow-lg' : edit ? 'bg-blue-50/40' : 'bg-white hover:bg-gray-50/60'}`}
      onContextMenu={onContextMenu}
      onBlur={(e) => {
        if (edit && !e.currentTarget.contains(e.relatedTarget as Node | null)) onCommit();
      }}
    >
      <td className="px-1 text-center">
        <button
          {...attributes}
          {...listeners}
          className="cursor-grab touch-none rounded p-1 text-gray-300 hover:bg-gray-100 hover:text-gray-500 active:cursor-grabbing"
          aria-label="拖曳排序"
        >
          <GripVertical size={16} />
        </button>
      </td>
      <td className="px-1 py-1.5">{renderCell('code', '例如 11 車', 'font-bold text-gray-900')}</td>
      <td className="px-1 py-1.5">{renderCell('plate', '', 'font-mono text-xs leading-[22px] text-gray-500')}</td>
      <td className="px-2 py-1.5">
        {item.category === 'vehicle' && (() => {
          const n = radioCountOf(item);
          return (
            <div className={`inline-flex items-center overflow-hidden rounded-lg border border-gray-300 bg-white ${item.status === 'in' ? '' : 'opacity-40'}`}>
              <button onClick={() => onRadioCount(-1)} disabled={n <= 0} className="h-7 w-6 font-bold text-gray-500 hover:bg-gray-100 disabled:text-gray-200" aria-label="減少車裝台">−</button>
              <span className={`min-w-[24px] text-center text-sm font-bold ${n ? 'text-gray-900' : 'text-gray-300'}`}>{n}</span>
              <button onClick={() => onRadioCount(1)} className="h-7 w-6 font-bold text-gray-500 hover:bg-gray-100" aria-label="增加車裝台">＋</button>
            </div>
          );
        })()}
      </td>
      <td className="px-2 py-1.5">
        <div className="inline-flex overflow-hidden rounded-lg border border-gray-300">
          {RADIO_STATUSES.map(status => (
            <button
              key={status.id}
              onClick={() => onStatus(status.id)}
              className={`border-r border-gray-200 px-3 py-1 text-xs font-bold transition-colors last:border-r-0 ${item.status === status.id ? STATUS_ACTIVE[status.id] : 'bg-white text-gray-500 hover:bg-gray-100'}`}
            >
              {status.label}
            </button>
          ))}
        </div>
      </td>
      <td className="px-1 py-1.5">{renderCell('note', '', 'text-gray-600')}</td>
      <td className="px-1 text-center">
        {edit ? (
          <div className="flex justify-center gap-0.5">
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCommit} className="rounded p-1 text-green-600 hover:bg-green-50" title="完成">
              <Check size={16} />
            </button>
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCancel} className="rounded p-1 text-gray-400 hover:bg-gray-100" title="取消">
              <X size={16} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => onStartEdit('row')}
            className="rounded p-1.5 text-gray-300 hover:bg-blue-50 hover:text-blue-600 group-hover:text-gray-500"
            title="編輯"
          >
            <Edit2 size={14} />
          </button>
        )}
      </td>
    </tr>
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
