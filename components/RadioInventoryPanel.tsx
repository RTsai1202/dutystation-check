import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  DndContext,
  closestCenter,
  pointerWithin,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  DragOverlay,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Check, ChevronDown, Edit2, GripVertical, History, Plus, RotateCcw, Trash2, X } from 'lucide-react';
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
  moveRadioItemNear,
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
  materializeLanes,
  portableLanes,
  setRadioLane,
  shortestLane,
  PORTABLE_LANES,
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
  const [celebrating, setCelebrating] = useState(false);
  const [showFixed, setShowFixed] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overLane, setOverLane] = useState<number | null>(null);
  // 跨欄拖曳時顯示藍色插入線：插在某台前後，或排到某欄最後
  const [dropHint, setDropHint] = useState<DropHint>(null);
  const [laneCount, setLaneCount] = useState(PORTABLE_LANES);
  const laneBoxRef = useRef<HTMLDivElement>(null);

  // 寫入前補上手提台的欄位，舊資料第一次異動後就固定
  const emit = (list: RadioItem[], entries?: RadioLogEntry[]) => onChange(materializeLanes(list), entries);

  // 依手提台區塊寬度決定排幾欄：每欄至少 12.25rem，最多五欄
  useLayoutEffect(() => {
    const box = laneBoxRef.current;
    if (!box) return;
    const update = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setLaneCount(Math.max(1, Math.min(PORTABLE_LANES, Math.floor((box.clientWidth + 0.5 * rem) / (12.75 * rem)))));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const fixedRef = useRef<HTMLDivElement>(null);

  // 清點完畢：慶祝動畫播完後關閉面板
  const handleDone = () => {
    if (celebrating) return;
    if (edit) commitEdit();
    setCelebrating(true);
    window.setTimeout(() => {
      setCelebrating(false);
      onClose?.();
    }, 1300);
  };

  // 依類別排好，畫面順序與拖曳順序一致
  const ordered = useMemo(
    () => RADIO_CATEGORIES.flatMap(c => items.filter(item => item.category === c.id)),
    [items],
  );
  const counts = useMemo(() => countRadios(items), [items]);
  const vehicleCounts = useMemo(() => countVehicles(items), [items]);
  const vehicles = useMemo(() => ordered.filter(item => item.category === 'vehicle'), [ordered]);
  const awayLines = useMemo(() => radioAwayLines(ordered), [ordered]);
  const laneMap = useMemo(() => portableLanes(ordered), [ordered]);
  const displayLane = (id: string) => Math.min(laneMap.get(id) ?? 0, laneCount - 1);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  useEffect(() => {
    if (!showFixed) return;
    const handlePointer = (e: MouseEvent) => {
      if (menu) return;
      if (fixedRef.current && !fixedRef.current.contains(e.target as Node)) setShowFixed(false);
    };
    document.addEventListener('mousedown', handlePointer);
    return () => document.removeEventListener('mousedown', handlePointer);
  }, [showFixed, menu]);

  const startEdit = (item: RadioItem, field: EditState['field']) => {
    setDraft({ code: item.code, plate: item.plate, note: item.note });
    setEdit({ id: item.id, field });
  };

  const removeItem = (id: string) => {
    emit(removeRadioItem(ordered, id));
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
    emit(applyDraft(ordered));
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
    const after = afterId && base.some(i => i.id === afterId) ? afterId : undefined;
    if (category === 'portable') {
      const afterItem = after ? base.find(i => i.id === after) : undefined;
      item.lane = afterItem?.category === 'portable' ? displayLane(afterItem.id) : shortestLane(base, laneCount);
    }
    emit(insertRadioItem(base, item, after));
    setNewId(item.id);
    setDraft({ code: '', plate: '', note: '' });
    setEdit({ id: item.id, field: 'row' });
  };

  const changeRadioCount = (id: string, delta: number) => {
    emit(ordered.map(item => item.id === id ? { ...item, radioCount: clampRadioCount(radioCountOf(item) + delta) } : item));
  };

  const changeStatus = (id: string, status: RadioStatus) => {
    const result = setRadioStatus(ordered, id, status);
    if (result.entries.length) emit(result.items, result.entries);
  };

  const handleReset = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    const result = resetAllInStation(ordered);
    emit(result.items, result.entries);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setOverLane(null);
    setDropHint(null);
    const dragId = String(active.id);
    const overId = String(over.id);
    const base = materializeLanes(ordered);
    if (overId.startsWith(LANE_PREFIX)) {
      emit(setRadioLane(moveRadioItemToCategory(base, dragId, 'portable'), dragId, Number(overId.slice(LANE_PREFIX.length))));
      return;
    }
    if (overId.startsWith(COLUMN_PREFIX)) {
      const category = overId.slice(COLUMN_PREFIX.length) as RadioCategory;
      const moved = moveRadioItemToCategory(base, dragId, category);
      emit(category === 'portable' ? setRadioLane(moved, dragId, shortestLane(base, laneCount)) : moved);
      return;
    }
    const dragged = base.find(item => item.id === dragId);
    const target = base.find(item => item.id === overId);
    if (!dragged || !target) return;
    const sameList = dragged.category === target.category
      && (target.category !== 'portable' || displayLane(dragId) === displayLane(overId));
    let moved: RadioItem[];
    if (sameList) {
      moved = moveRadioItem(base, dragId, overId);
    } else {
      moved = moveRadioItemNear(base, dragId, overId, isLowerHalf(event));
    }
    emit(target.category === 'portable' ? setRadioLane(moved, dragId, displayLane(overId)) : moved);
  };

  // 滑鼠所在的卡片優先，其次是手提台的某一欄，最後才是整個類別欄
  const collision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    if (within.length) {
      const rank = (id: string) => id.startsWith(COLUMN_PREFIX) ? 2 : id.startsWith(LANE_PREFIX) ? 1 : 0;
      return [...within].sort((a, b) => rank(String(a.id)) - rank(String(b.id))).slice(0, 1);
    }
    return closestCenter(args);
  };

  // 同一欄內由排序動畫讓位；跨欄時才需要插入線
  const hintFor = (event: DragMoveEvent): DropHint => {
    const { active, over } = event;
    if (!over) return null;
    const dragId = String(active.id);
    const overId = String(over.id);
    if (overId === dragId) return null;
    if (overId.startsWith(LANE_PREFIX)) return { kind: 'lane', lane: Number(overId.slice(LANE_PREFIX.length)) };
    if (overId.startsWith(COLUMN_PREFIX)) {
      const category = overId.slice(COLUMN_PREFIX.length) as RadioCategory;
      return category === 'portable'
        ? { kind: 'lane', lane: Math.min(shortestLane(ordered, laneCount), laneCount - 1) }
        : { kind: 'end', category };
    }
    const dragged = ordered.find(item => item.id === dragId);
    const target = ordered.find(item => item.id === overId);
    if (!dragged || !target) return null;
    const sameList = dragged.category === target.category
      && (target.category !== 'portable' || displayLane(dragId) === displayLane(overId));
    return sameList ? null : { kind: 'item', id: overId, after: isLowerHalf(event) };
  };

  const updateHint = (event: DragMoveEvent) => {
    const next = hintFor(event);
    setDropHint(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
  };

  const laneOfOver = (overId: string | null): number | null => {
    if (!overId) return null;
    if (overId.startsWith(LANE_PREFIX)) return Number(overId.slice(LANE_PREFIX.length));
    const target = ordered.find(item => item.id === overId);
    return target?.category === 'portable' ? displayLane(target.id) : null;
  };

  const openMenu = (e: React.MouseEvent, category: RadioCategory, itemId?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, category, itemId });
  };

  const renderCard = (item: RadioItem) => (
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
      onLink={(vehicleId) => emit(setLinkedVehicle(ordered, item.id, vehicleId))}
      onContextMenu={(e) => openMenu(e, item.category, item.id)}
      dropLine={dropHint?.kind === 'item' && dropHint.id === item.id ? (dropHint.after ? 'after' : 'before') : undefined}
    />
  );
  const fixedCards = ordered.filter(item => item.category === 'fixed');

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
          <button
            onClick={handleDone}
            className="flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-emerald-600"
          >
            <Check size={14} strokeWidth={3} /> 清點完畢
          </button>
          {onClose && (
            <button onClick={onClose} className="rounded-lg p-1.5 text-white/70 hover:bg-white/20 hover:text-white" title="關閉">
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-gray-200 bg-white px-5 py-3 md:grid-cols-4 xl:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.8fr)]">
        {summary.map(s => {
          const value = (
            <div className="text-2xl font-extrabold text-slate-900">
              {s.inStation}<span className="ml-1 text-base font-bold text-slate-400">/ {s.total}</span>
            </div>
          );
          if (s.label !== '固定台') {
            return (
              <div key={s.label} className="rounded-xl bg-slate-100 px-4 py-2">
                <div className="text-xs font-bold text-slate-500">{s.label}</div>
                {value}
              </div>
            );
          }
          return (
            <div key={s.label} ref={fixedRef} className="relative">
              <button
                onClick={() => setShowFixed(v => !v)}
                className={`group/fixed flex w-full items-center justify-between rounded-xl px-4 py-2 text-left transition-colors ${showFixed ? 'bg-indigo-100 ring-2 ring-indigo-200' : 'bg-slate-100 hover:bg-slate-200/70'}`}
              >
                <div>
                  <div className="text-xs font-bold text-slate-500">{s.label}</div>
                  {value}
                </div>
                <ChevronDown size={16} className={`text-slate-400 transition-transform ${showFixed ? 'rotate-180 text-indigo-500' : 'opacity-0 group-hover/fixed:opacity-100'}`} />
              </button>
              {showFixed && (
                <div className="absolute left-0 top-full z-30 mt-2 w-[20rem] overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl">
                  <div className="flex items-center justify-between bg-indigo-50 px-3 py-2" onContextMenu={(e) => openMenu(e, 'fixed')}>
                    <span className="text-sm font-bold text-indigo-900">固定台</span>
                    <button
                      onClick={() => addItem('fixed')}
                      className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-indigo-600 hover:bg-indigo-100"
                    >
                      <Plus size={14} /> 新增
                    </button>
                  </div>
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <div className="max-h-80 min-h-[48px] overflow-y-auto" onContextMenu={(e) => openMenu(e, 'fixed')}>
                      <SortableContext items={fixedCards.map(item => item.id)} strategy={verticalListSortingStrategy}>
                        {fixedCards.map(renderCard)}
                      </SortableContext>
                      {fixedCards.length === 0 && <div className="py-3 text-center text-sm text-gray-400">還沒有固定台</div>}
                    </div>
                  </DndContext>
                </div>
              )}
            </div>
          );
        })}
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

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={(e) => setActiveId(String(e.active.id))}
        onDragOver={(e) => { setOverLane(laneOfOver(e.over ? String(e.over.id) : null)); updateHint(e); }}
        onDragMove={updateHint}
        onDragEnd={handleDragEnd}
        onDragCancel={() => { setActiveId(null); setOverLane(null); setDropHint(null); }}
      >
        <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto p-4 lg:grid-cols-[18.5rem_minmax(0,1fr)] lg:overflow-hidden">
          {RADIO_CATEGORIES.filter(category => category.id !== 'fixed').map(category => {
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
                {category.id === 'portable' ? (
                  <div className="min-h-[60px] lg:flex-1 lg:overflow-y-auto" onContextMenu={(e) => openMenu(e, category.id)}>
                    <div
                      ref={laneBoxRef}
                      className="grid min-h-full gap-x-2"
                      style={{ gridTemplateColumns: `repeat(${laneCount}, minmax(0, 1fr))` }}
                    >
                      {Array.from({ length: laneCount }, (_, lane) => {
                        const laneCards = cards.filter(item => displayLane(item.id) === lane);
                        return (
                          <PortableLane key={lane} lane={lane} highlight={overLane === lane}>
                            <SortableContext items={laneCards.map(item => item.id)} strategy={verticalListSortingStrategy}>
                              {laneCards.map(renderCard)}
                            </SortableContext>
                            {dropHint?.kind === 'lane' && dropHint.lane === lane && <DropLine className="relative mt-1" />}
                          </PortableLane>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="min-h-[60px] lg:flex-1 lg:overflow-y-auto" onContextMenu={(e) => openMenu(e, category.id)}>
                    <SortableContext items={cards.map(item => item.id)} strategy={verticalListSortingStrategy}>
                      {cards.map(renderCard)}
                    </SortableContext>
                    {dropHint?.kind === 'end' && dropHint.category === category.id && <DropLine className="relative mt-1" />}
                  </div>
                )}
              </RadioColumn>
            );
          })}
        </div>
        {/* 拖曳時的卡片浮在最上層，跨欄拖也不會被欄位邊界裁掉 */}
        <DragOverlay dropAnimation={null}>
          {activeId ? <DragPreview item={ordered.find(item => item.id === activeId)} /> : null}
        </DragOverlay>
      </DndContext>

      {celebrating && <DoneCelebration />}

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

const CONFETTI_COLORS = ['#10b981', '#38bdf8', '#f59e0b', '#f472b6', '#a78bfa', '#34d399'];

// 清點完畢的慶祝效果：綠圈彈出、勾勾一筆畫出、彩點散開
const DoneCelebration: React.FC = () => {
  const dots = Array.from({ length: 14 }, (_, i) => {
    const angle = (i / 14) * Math.PI * 2;
    const dist = 92 + (i % 3) * 16;
    return {
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      size: 7 + (i % 3) * 2,
      delay: 120 + (i % 4) * 25,
    };
  });
  return ReactDOM.createPortal(
    <div className="pointer-events-none fixed inset-0 z-[10060] flex items-center justify-center">
      <style>{`
        @keyframes rc-backdrop { 0% { opacity: 0 } 15% { opacity: 1 } 80% { opacity: 1 } 100% { opacity: 0 } }
        @keyframes rc-pop { 0% { transform: scale(0.3); opacity: 0 } 45% { transform: scale(1.08); opacity: 1 } 65% { transform: scale(0.97) } 80% { transform: scale(1) } 100% { transform: scale(1); opacity: 1 } }
        @keyframes rc-fadeout { 0%, 78% { opacity: 1 } 100% { opacity: 0; transform: scale(0.92) } }
        @keyframes rc-ring { 0% { transform: scale(0.8); opacity: 0.6 } 100% { transform: scale(1.9); opacity: 0 } }
        @keyframes rc-draw { to { stroke-dashoffset: 0 } }
        @keyframes rc-burst { 0% { transform: translate(0, 0) scale(0.4); opacity: 0 } 25% { opacity: 1 } 100% { transform: translate(var(--dx), var(--dy)) scale(1); opacity: 0 } }
        @media (prefers-reduced-motion: reduce) {
          .rc-anim, .rc-ring, .rc-dot { animation: rc-backdrop 1.3s ease both !important; }
          .rc-check { stroke-dashoffset: 0 !important; animation: none !important; }
        }
      `}</style>
      <div className="absolute inset-0 bg-white/40 backdrop-blur-[1px]" style={{ animation: 'rc-backdrop 1.3s ease both' }} />
      <div className="relative" style={{ animation: 'rc-fadeout 1.3s ease both' }}>
        <div className="rc-ring absolute inset-0 rounded-full bg-emerald-400" style={{ animation: 'rc-ring 0.9s 0.15s ease-out both' }} />
        {dots.map((d, i) => (
          <span
            key={i}
            className="rc-dot absolute left-1/2 top-1/2 rounded-full"
            style={{
              width: d.size, height: d.size, marginLeft: -d.size / 2, marginTop: -d.size / 2,
              background: d.color,
              ['--dx' as string]: `${d.x}px`, ['--dy' as string]: `${d.y}px`,
              animation: `rc-burst 0.8s ${d.delay}ms cubic-bezier(0.2, 0.7, 0.3, 1) both`,
            } as React.CSSProperties}
          />
        ))}
        <div
          className="rc-anim relative flex h-32 w-32 items-center justify-center rounded-full bg-emerald-500 shadow-2xl shadow-emerald-500/40"
          style={{ animation: 'rc-pop 0.55s cubic-bezier(0.2, 0.9, 0.3, 1.2) both' }}
        >
          <svg width="68" height="68" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
            <path className="rc-check" d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray="24" strokeDashoffset="24" style={{ animation: 'rc-draw 0.4s 0.3s ease-out forwards' }} />
          </svg>
        </div>
      </div>
      <div className="absolute mt-56 text-lg font-extrabold text-emerald-700" style={{ animation: 'rc-backdrop 1.3s 0.1s ease both' }}>清點完畢</div>
    </div>,
    document.body,
  );
};

const DragPreview: React.FC<{ item?: RadioItem }> = ({ item }) => {
  if (!item) return null;
  return (
    <div className="inline-flex max-w-full cursor-grabbing items-center gap-2 rounded-lg border border-blue-300 bg-white/95 px-2 py-1.5 shadow-xl ring-2 ring-blue-100">
      <GripVertical size={15} className="shrink-0 text-gray-400" />
      <span className="truncate text-sm font-bold text-gray-900">{item.code || '未命名'}</span>
      <span className={`ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-xs font-bold ${STATUS_ACTIVE[item.status]}`}>{radioStatusLabel(item.status)}</span>
    </div>
  );
};

type DropHint =
  | { kind: 'item'; id: string; after: boolean }
  | { kind: 'lane'; lane: number }
  | { kind: 'end'; category: RadioCategory }
  | null;

// 拖曳中的卡片中心低於目標卡片中心，就算放在目標後面
const isLowerHalf = (event: { active: DragMoveEvent['active']; over: DragMoveEvent['over'] }): boolean => {
  const rect = event.active.rect.current.translated;
  if (!rect || !event.over) return true;
  return rect.top + rect.height / 2 > event.over.rect.top + event.over.rect.height / 2;
};

const DropLine: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`pointer-events-none mx-1 h-[3px] rounded-full bg-blue-500 shadow-[0_0_0_3px_rgba(59,130,246,0.18)] ${className}`}>
    <span className="absolute -left-1 -top-[3px] h-[9px] w-[9px] rounded-full border-2 border-blue-500 bg-white" />
  </div>
);

const COLUMN_PREFIX = 'column:';
const LANE_PREFIX = 'lane:';

// 手提台的每一欄各自是放置區，拖到欄內空白處就排到該欄最後
const PortableLane: React.FC<{ lane: number; highlight: boolean; children: React.ReactNode }> = ({ lane, highlight, children }) => {
  const { setNodeRef } = useDroppable({ id: `${LANE_PREFIX}${lane}` });
  return (
    <div ref={setNodeRef} className={`min-h-[60px] rounded-lg transition-colors ${highlight ? 'bg-blue-50/70' : ''}`}>
      {children}
    </div>
  );
};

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

const CODE_WIDTH: Record<RadioCategory, string> = {
  vehicle: 'w-14 shrink-0',
  portable: 'min-w-0 flex-1',
  fixed: 'min-w-0 flex-1',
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
  dropLine?: 'before' | 'after';
}> = ({ item, vehicles, edit, draft, onDraftChange, onStartEdit, onCommit, onCancel, onStatus, onRadioCount, onLink, onContextMenu, dropLine }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    position: 'relative',
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.35 : undefined,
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
      className={`group border-b border-gray-100 px-2 py-1 ${isDragging ? 'bg-blue-50' : edit ? 'bg-blue-50/40' : 'bg-white hover:bg-gray-50/70'}`}
      onContextMenu={onContextMenu}
      onBlur={(e) => {
        if (edit && !e.currentTarget.contains(e.relatedTarget as Node | null)) onCommit();
      }}
    >
      {dropLine && <DropLine className={`absolute inset-x-0 z-10 ${dropLine === 'before' ? '-top-[2px]' : '-bottom-[2px]'}`} />}
      <div className="flex items-center gap-1">
        <button
          {...attributes}
          {...listeners}
          className="shrink-0 cursor-grab touch-none rounded p-0.5 text-gray-300 hover:bg-gray-100 hover:text-gray-500 active:cursor-grabbing"
          aria-label="拖曳排序"
        >
          <GripVertical size={15} />
        </button>
        <div className={CODE_WIDTH[item.category]}>{renderCell('code', '代號', 'font-bold text-gray-900')}</div>
        {item.category === 'vehicle' && (
          <>
            <div className={`ml-auto inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-gray-300 bg-white ${item.status === 'in' ? '' : 'opacity-40'}`} title="車裝台數量">
              <button onClick={() => onRadioCount(-1)} tabIndex={edit ? -1 : undefined} disabled={n <= 0} className="h-6 w-5 font-bold text-gray-500 hover:bg-gray-100 disabled:text-gray-200" aria-label="減少車裝台">−</button>
              <span className={`min-w-[20px] text-center text-sm font-bold ${n ? 'text-gray-900' : 'text-gray-300'}`}>{n}</span>
              <button onClick={() => onRadioCount(1)} tabIndex={edit ? -1 : undefined} className="h-6 w-5 font-bold text-gray-500 hover:bg-gray-100" aria-label="增加車裝台">＋</button>
            </div>
          </>
        )}
        {item.category === 'fixed' ? (
          item.status === 'in' ? <div className="ml-auto" /> : (
            <button
              onClick={() => onStatus('in')}
              className="ml-auto shrink-0 rounded-md bg-red-50 px-1.5 py-0.5 text-xs font-bold text-red-600 hover:bg-red-100"
              title="改回在隊"
            >
              {radioStatusLabel(item.status)}・改回在隊
            </button>
          )
        ) : (
        <div className={`${item.category === 'vehicle' ? '' : 'ml-auto '}inline-flex shrink-0 overflow-hidden rounded-lg border border-gray-300`}>
          {RADIO_STATUSES.map(status => (
            <button
              key={status.id}
              onClick={() => onStatus(status.id)}
              tabIndex={edit ? -1 : undefined}
              className={`border-r border-gray-200 ${item.category === 'portable' ? 'px-1' : 'px-1.5'} py-0.5 text-xs font-bold transition-colors last:border-r-0 ${item.status === status.id ? STATUS_ACTIVE[status.id] : 'bg-white text-gray-500 hover:bg-gray-100'}`}
            >
              {status.label}
            </button>
          ))}
        </div>
        )}
      </div>
      <div className="flex items-center gap-1 pl-6">
        <div className="min-w-0 flex-1">{renderCell('note', '備註', 'text-xs leading-[18px] text-gray-600')}</div>
        {item.category === 'portable' && (
          // 沒隨車時滑鼠移上卡片才顯示；有隨車固定顯示；箭頭都只在滑鼠移上時出現
          <div className={`relative w-[4.5rem] shrink-0 transition-opacity ${linkedVehicle ? '' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'}`}>
            <select
              value={linkedVehicle?.id || ''}
              onChange={(e) => onLink(e.target.value || null)}
              tabIndex={edit ? -1 : undefined}
              className={`w-full cursor-pointer appearance-none rounded-md border py-0 pl-1.5 pr-4 text-[11px] leading-[18px] font-bold outline-none focus:border-blue-400 ${linkedVehicle ? 'border-sky-200 bg-sky-50 text-sky-800 group-hover:border-sky-300' : 'border-gray-200 bg-white text-gray-400'}`}
              title="隨哪台車出勤、回隊"
            >
              <option value="">不隨車</option>
              {vehicles.map(v => <option key={v.id} value={v.id}>隨 {radioDisplayName(v)}</option>)}
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-gray-400 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
        )}
        {edit ? (
          <div className="flex shrink-0 gap-0.5">
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCommit} className="rounded p-0.5 text-green-600 hover:bg-green-50" title="完成">
              <Check size={15} />
            </button>
            <button onMouseDown={(e) => e.preventDefault()} onClick={onCancel} className="rounded p-0.5 text-gray-400 hover:bg-gray-100" title="取消">
              <X size={15} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => onStartEdit('row')}
            className="shrink-0 rounded p-0.5 text-gray-300 opacity-0 transition-opacity hover:bg-blue-50 hover:text-blue-600 focus:opacity-100 group-hover:text-gray-500 group-hover:opacity-100"
            title="編輯"
          >
            <Edit2 size={13} />
          </button>
        )}
      </div>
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
