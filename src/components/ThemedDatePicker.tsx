import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';

export interface ThemedDatePickerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  title?: string;
  required?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

const ITEM_HEIGHT = 44;
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CAL_HEAD_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const CAL_HEAD_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

type PickerMode = 'calendar' | 'wheel';

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function todayParts(): DateParts {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

function parseIsoDate(raw: string | undefined): DateParts | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12) return null;
  const maxD = daysInMonth(year, month);
  if (day < 1 || day > maxD) return null;
  return { year, month, day };
}

function formatIsoDate(parts: DateParts): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function clampDateParts(parts: DateParts, min?: DateParts | null, max?: DateParts | null): DateParts {
  const clampedDay = Math.min(parts.day, daysInMonth(parts.year, parts.month));
  let result: DateParts = { year: parts.year, month: parts.month, day: clampedDay };
  const iso = formatIsoDate(result);
  if (min && iso < formatIsoDate(min)) result = { ...min };
  if (max && formatIsoDate(result) > formatIsoDate(max)) result = { ...max };
  return result;
}

function isDateDisabled(parts: DateParts, min?: DateParts | null, max?: DateParts | null): boolean {
  const iso = formatIsoDate(parts);
  if (min && iso < formatIsoDate(min)) return true;
  if (max && iso > formatIsoDate(max)) return true;
  return false;
}

interface WheelColumnProps {
  items: Array<{ value: number; label: string }>;
  selectedValue: number;
  onSelect: (value: number) => void;
  ariaLabel: string;
}

/**
 * 单列滚轮：同时支持桌面鼠标滚轮、鼠标按住拖拽、移动端触摸滚动与点击定位。
 */
function WheelColumn({ items, selectedValue, onSelect, ariaLabel }: WheelColumnProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const settleTimerRef = useRef<number | null>(null);
  const isProgrammaticRef = useRef(false);
  const wheelAccumRef = useRef(0);
  const dragStateRef = useRef<{ active: boolean; startY: number; startScrollTop: number; moved: boolean }>({
    active: false,
    startY: 0,
    startScrollTop: 0,
    moved: false,
  });
  const [dragging, setDragging] = useState(false);

  const selectedIndex = useMemo(() => {
    const idx = items.findIndex((item) => item.value === selectedValue);
    return idx >= 0 ? idx : 0;
  }, [items, selectedValue]);

  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // 同步外部选中值到滚动位置
  useEffect(() => {
    const el = listRef.current;
    if (!el || dragStateRef.current.active) return;
    const targetTop = selectedIndex * ITEM_HEIGHT;
    if (Math.abs(el.scrollTop - targetTop) > 2) {
      isProgrammaticRef.current = true;
      el.scrollTop = targetTop;
      window.setTimeout(() => { isProgrammaticRef.current = false; }, 90);
    }
  }, [selectedIndex, items.length]);

  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
  }, []);

  const commitFromScroll = useCallback(() => {
    const el = listRef.current;
    const curItems = itemsRef.current;
    if (!el || curItems.length === 0) return;
    const idx = Math.max(0, Math.min(curItems.length - 1, Math.round(el.scrollTop / ITEM_HEIGHT)));
    const targetTop = idx * ITEM_HEIGHT;
    if (Math.abs(el.scrollTop - targetTop) > 1) {
      isProgrammaticRef.current = true;
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
      window.setTimeout(() => { isProgrammaticRef.current = false; }, 140);
    }
    const nextItem = curItems[idx];
    if (nextItem && nextItem.value !== selectedValue) {
      onSelectRef.current(nextItem.value);
    }
  }, [selectedValue]);

  // 桌面鼠标滚轮：直接按刻度步进，避免原生 scroll-snap 回弹导致滚不动
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const handleWheel = (event: WheelEvent) => {
      const curItems = itemsRef.current;
      if (curItems.length <= 1) return;
      event.preventDefault();
      event.stopPropagation();

      const delta = event.deltaMode === 1
        ? event.deltaY * 28
        : event.deltaMode === 2
          ? event.deltaY * 120
          : event.deltaY;

      wheelAccumRef.current += delta;
      const threshold = 24;
      if (Math.abs(wheelAccumRef.current) < threshold) return;

      const rawSteps = Math.trunc(wheelAccumRef.current / threshold);
      wheelAccumRef.current -= rawSteps * threshold;
      const steps = Math.max(-3, Math.min(3, rawSteps));
      const nextIdx = Math.max(0, Math.min(curItems.length - 1, selectedIndexRef.current + steps));
      if (nextIdx === selectedIndexRef.current) return;

      isProgrammaticRef.current = true;
      el.scrollTop = nextIdx * ITEM_HEIGHT;
      window.setTimeout(() => { isProgrammaticRef.current = false; }, 100);
      onSelectRef.current(curItems[nextIdx].value);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  // 桌面鼠标按住拖拽滚动
  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      if (!dragStateRef.current.active) return;
      const el = listRef.current;
      if (!el) return;
      const dy = event.clientY - dragStateRef.current.startY;
      if (Math.abs(dy) > 3) dragStateRef.current.moved = true;
      el.scrollTop = dragStateRef.current.startScrollTop - dy;
    };

    const onMouseUp = () => {
      if (!dragStateRef.current.active) return;
      dragStateRef.current.active = false;
      setDragging(false);
      if (dragStateRef.current.moved) {
        commitFromScroll();
        window.setTimeout(() => { dragStateRef.current.moved = false; }, 60);
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [commitFromScroll]);

  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const el = listRef.current;
    if (!el) return;
    dragStateRef.current = {
      active: true,
      startY: event.clientY,
      startScrollTop: el.scrollTop,
      moved: false,
    };
    setDragging(true);
  };

  const handleScroll = useCallback(() => {
    if (isProgrammaticRef.current || dragStateRef.current.active) return;
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(commitFromScroll, 85);
  }, [commitFromScroll]);

  const handleClickItem = (index: number, value: number) => {
    if (dragStateRef.current.moved) return;
    const el = listRef.current;
    if (el) {
      isProgrammaticRef.current = true;
      el.scrollTo({ top: index * ITEM_HEIGHT, behavior: 'smooth' });
      window.setTimeout(() => { isProgrammaticRef.current = false; }, 140);
    }
    if (value !== selectedValue) {
      onSelect(value);
    }
  };

  return (
    <div
      ref={listRef}
      className={`themed-date-wheel-col${dragging ? ' is-dragging' : ''}`}
      role="listbox"
      aria-label={ariaLabel}
      onScroll={handleScroll}
      onMouseDown={handleMouseDown}
    >
      <div className="themed-date-wheel-spacer" aria-hidden="true" />
      {items.map((item, idx) => {
        const active = item.value === selectedValue;
        return (
          <button
            key={item.value}
            type="button"
            role="option"
            aria-selected={active}
            className={`themed-date-wheel-item${active ? ' is-active' : ''}`}
            onClick={() => handleClickItem(idx, item.value)}
          >
            {item.label}
          </button>
        );
      })}
      <div className="themed-date-wheel-spacer" aria-hidden="true" />
    </div>
  );
}

/**
 * 跟随全站 5 套外观风格与深浅模式的自定义日期选择器：
 * - 支持「日历选择」与「滚轮速选」双模式一键切换
 * - 滚轮支持鼠标滚轮、鼠标拖拽与移动端触摸惯性，不再只能点击临近项
 */
export default function ThemedDatePicker({
  id,
  value,
  onChange,
  min,
  max,
  placeholder,
  title,
  required = false,
  clearable,
  disabled = false,
  className = '',
  ariaLabel,
}: ThemedDatePickerProps) {
  const { lang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PickerMode>('calendar');
  const [isMobile, setIsMobile] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 850 : false));
  const dialogId = useId();

  const minParts = useMemo(() => parseIsoDate(min), [min]);
  const maxParts = useMemo(() => parseIsoDate(max), [max]);
  const parsedValue = useMemo(() => parseIsoDate(value), [value]);

  const initialDraft = useMemo(
    () => clampDateParts(parsedValue ?? todayParts(), minParts, maxParts),
    [parsedValue, minParts, maxParts],
  );
  const [draft, setDraft] = useState<DateParts>(initialDraft);
  const [viewYear, setViewYear] = useState<number>(initialDraft.year);
  const [viewMonth, setViewMonth] = useState<number>(initialDraft.month);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 850);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const openPicker = () => {
    if (disabled) return;
    const next = clampDateParts(parsedValue ?? todayParts(), minParts, maxParts);
    setDraft(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    setMode('calendar');
    setOpen(true);
  };

  const nowYear = new Date().getFullYear();
  const startYear = Math.min(minParts?.year ?? 1970, draft.year, nowYear - 50);
  const endYear = Math.max(maxParts?.year ?? nowYear + 10, draft.year, nowYear + 10);

  const yearItems = useMemo(() => {
    const list: Array<{ value: number; label: string }> = [];
    for (let y = startYear; y <= endYear; y += 1) {
      list.push({ value: y, label: lang === 'en' ? String(y) : `${y}年` });
    }
    return list;
  }, [startYear, endYear, lang]);

  const monthItems = useMemo(() => {
    const minM = minParts && draft.year === minParts.year ? minParts.month : 1;
    const maxM = maxParts && draft.year === maxParts.year ? maxParts.month : 12;
    const list: Array<{ value: number; label: string }> = [];
    for (let m = minM; m <= maxM; m += 1) {
      list.push({ value: m, label: lang === 'en' ? pad2(m) : `${m}月` });
    }
    return list;
  }, [draft.year, minParts, maxParts, lang]);

  const dayItems = useMemo(() => {
    const total = daysInMonth(draft.year, draft.month);
    const minD = minParts && draft.year === minParts.year && draft.month === minParts.month ? minParts.day : 1;
    const maxD = maxParts && draft.year === maxParts.year && draft.month === maxParts.month ? maxParts.day : total;
    const list: Array<{ value: number; label: string }> = [];
    for (let d = minD; d <= maxD; d += 1) {
      list.push({ value: d, label: lang === 'en' ? pad2(d) : `${d}日` });
    }
    return list;
  }, [draft.year, draft.month, minParts, maxParts, lang]);

  const updateYear = useCallback((year: number) => {
    setDraft((prev) => {
      const next = clampDateParts({ ...prev, year }, minParts, maxParts);
      setViewYear(next.year);
      setViewMonth(next.month);
      return next;
    });
  }, [minParts, maxParts]);

  const updateMonth = useCallback((month: number) => {
    setDraft((prev) => {
      const next = clampDateParts({ ...prev, month }, minParts, maxParts);
      setViewYear(next.year);
      setViewMonth(next.month);
      return next;
    });
  }, [minParts, maxParts]);

  const updateDay = useCallback((day: number) => {
    setDraft((prev) => clampDateParts({ ...prev, day }, minParts, maxParts));
  }, [minParts, maxParts]);

  const shiftCalendarMonth = (delta: number) => {
    let nextMonth = viewMonth + delta;
    let nextYear = viewYear;
    while (nextMonth < 1) {
      nextMonth += 12;
      nextYear -= 1;
    }
    while (nextMonth > 12) {
      nextMonth -= 12;
      nextYear += 1;
    }
    if (nextYear < startYear) {
      nextYear = startYear;
      nextMonth = 1;
    } else if (nextYear > endYear) {
      nextYear = endYear;
      nextMonth = 12;
    }
    setViewYear(nextYear);
    setViewMonth(nextMonth);
  };

  const shiftCalendarYear = (delta: number) => {
    const nextYear = Math.max(startYear, Math.min(endYear, viewYear + delta));
    setViewYear(nextYear);
  };

  const todayIso = useMemo(() => formatIsoDate(todayParts()), []);
  const draftIso = formatIsoDate(draft);

  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(viewYear, viewMonth - 1, 1).getDay();
    const currentDays = daysInMonth(viewYear, viewMonth);
    const prevMonthYear = viewMonth === 1 ? viewYear - 1 : viewYear;
    const prevMonthNum = viewMonth === 1 ? 12 : viewMonth - 1;
    const prevMonthDays = daysInMonth(prevMonthYear, prevMonthNum);
    const nextMonthYear = viewMonth === 12 ? viewYear + 1 : viewYear;
    const nextMonthNum = viewMonth === 12 ? 1 : viewMonth + 1;

    const cells: Array<{
      parts: DateParts;
      iso: string;
      inCurrentMonth: boolean;
      disabled: boolean;
      isToday: boolean;
      isSelected: boolean;
    }> = [];

    for (let i = firstWeekday - 1; i >= 0; i -= 1) {
      const parts = { year: prevMonthYear, month: prevMonthNum, day: prevMonthDays - i };
      const iso = formatIsoDate(parts);
      cells.push({
        parts,
        iso,
        inCurrentMonth: false,
        disabled: isDateDisabled(parts, minParts, maxParts),
        isToday: iso === todayIso,
        isSelected: iso === draftIso,
      });
    }

    for (let d = 1; d <= currentDays; d += 1) {
      const parts = { year: viewYear, month: viewMonth, day: d };
      const iso = formatIsoDate(parts);
      cells.push({
        parts,
        iso,
        inCurrentMonth: true,
        disabled: isDateDisabled(parts, minParts, maxParts),
        isToday: iso === todayIso,
        isSelected: iso === draftIso,
      });
    }

    const totalCells = cells.length <= 35 ? 35 : 42;
    let nextDay = 1;
    while (cells.length < totalCells) {
      const parts = { year: nextMonthYear, month: nextMonthNum, day: nextDay };
      const iso = formatIsoDate(parts);
      cells.push({
        parts,
        iso,
        inCurrentMonth: false,
        disabled: isDateDisabled(parts, minParts, maxParts),
        isToday: iso === todayIso,
        isSelected: iso === draftIso,
      });
      nextDay += 1;
    }

    return cells;
  }, [viewYear, viewMonth, minParts, maxParts, todayIso, draftIso]);

  const handleSelectCalendarDay = (parts: DateParts, confirmImmediately = false) => {
    const next = clampDateParts(parts, minParts, maxParts);
    setDraft(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    if (confirmImmediately) {
      onChange(formatIsoDate(next));
      setOpen(false);
    }
  };

  const handleConfirm = () => {
    const nextIso = formatIsoDate(clampDateParts(draft, minParts, maxParts));
    onChange(nextIso);
    setOpen(false);
  };

  const handleToday = () => {
    const today = clampDateParts(todayParts(), minParts, maxParts);
    setDraft(today);
    setViewYear(today.year);
    setViewMonth(today.month);
  };

  const canClear = clearable ?? !required;
  const handleClear = () => {
    onChange('');
    setOpen(false);
  };

  const draftDateObj = new Date(draft.year, draft.month - 1, draft.day);
  const weekdayLabel = lang === 'en'
    ? WEEKDAYS_EN[draftDateObj.getDay()]
    : WEEKDAYS_ZH[draftDateObj.getDay()];
  const previewHeadline = lang === 'en'
    ? `${formatIsoDate(draft)} (${weekdayLabel})`
    : `${draft.year}年${draft.month}月${draft.day}日 · ${weekdayLabel}`;

  const calendarMonthLabel = lang === 'en'
    ? `${viewYear} / ${pad2(viewMonth)}`
    : `${viewYear}年 ${viewMonth}月`;

  const displayText = parsedValue
    ? formatIsoDate(parsedValue)
    : (placeholder || t('选择日期', 'Select date'));

  const weekdaysHeader = lang === 'en' ? CAL_HEAD_EN : CAL_HEAD_ZH;

  return (
    <>
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel || title || t('选择日期', 'Select date')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        className={`themed-date-trigger${open ? ' is-open' : ''}${!parsedValue ? ' is-placeholder' : ''}${className ? ` ${className}` : ''}`}
        onClick={openPicker}
      >
        <span className="themed-date-trigger-value">{displayText}</span>
        <svg className="themed-date-trigger-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <rect x="2.5" y="4" width="15" height="13.5" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6.5 2.5v3M13.5 2.5v3M2.5 8.2h15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          className={`themed-date-backdrop${isMobile ? ' is-sheet' : ' is-modal'}`}
          onClick={() => setOpen(false)}
        >
          <div
            id={dialogId}
            role="dialog"
            aria-modal="true"
            aria-label={title || t('选择日期', 'Select Date')}
            className={`themed-date-panel${isMobile ? ' is-sheet' : ' is-modal'}`}
            onClick={(e) => e.stopPropagation()}
          >
            {isMobile && <span className="themed-select-grabber" aria-hidden="true" />}
            <div className="themed-date-head">
              <button type="button" className="themed-date-action-cancel" onClick={() => setOpen(false)}>
                {t('取消', 'Cancel')}
              </button>
              <div className="themed-date-title-wrap">
                <strong>{title || t('选择日期', 'Select Date')}</strong>
                <span className="themed-date-preview">{previewHeadline}</span>
              </div>
              <button type="button" className="themed-date-action-confirm" onClick={handleConfirm}>
                {t('确定', 'Done')}
              </button>
            </div>

            <div className="themed-date-mode-bar" role="tablist" aria-label={t('选择方式', 'Picker mode')}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'calendar'}
                className={`themed-date-mode-tab${mode === 'calendar' ? ' is-active' : ''}`}
                onClick={() => {
                  setViewYear(draft.year);
                  setViewMonth(draft.month);
                  setMode('calendar');
                }}
              >
                {t('日历选择', 'Calendar')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'wheel'}
                className={`themed-date-mode-tab${mode === 'wheel' ? ' is-active' : ''}`}
                onClick={() => setMode('wheel')}
              >
                {t('滚轮速选', 'Wheel')}
              </button>
            </div>

            {mode === 'calendar' ? (
              <div className="themed-date-cal-stage">
                <div className="themed-date-cal-nav">
                  <div className="themed-date-cal-nav-group">
                    <button
                      type="button"
                      className="themed-date-cal-nav-btn"
                      onClick={() => shiftCalendarYear(-1)}
                      aria-label={t('上一年', 'Previous year')}
                      title={t('上一年', 'Previous year')}
                    >
                      «
                    </button>
                    <button
                      type="button"
                      className="themed-date-cal-nav-btn"
                      onClick={() => shiftCalendarMonth(-1)}
                      aria-label={t('上个月', 'Previous month')}
                      title={t('上个月', 'Previous month')}
                    >
                      ‹
                    </button>
                  </div>

                  <button
                    type="button"
                    className="themed-date-cal-month-btn"
                    onClick={() => setMode('wheel')}
                    title={t('点击切换到滚轮快速选年月', 'Tap to jump year/month with wheel')}
                  >
                    <span>{calendarMonthLabel}</span>
                    <span className="themed-date-cal-month-caret" aria-hidden="true">▾</span>
                  </button>

                  <div className="themed-date-cal-nav-group">
                    <button
                      type="button"
                      className="themed-date-cal-nav-btn"
                      onClick={() => shiftCalendarMonth(1)}
                      aria-label={t('下个月', 'Next month')}
                      title={t('下个月', 'Next month')}
                    >
                      ›
                    </button>
                    <button
                      type="button"
                      className="themed-date-cal-nav-btn"
                      onClick={() => shiftCalendarYear(1)}
                      aria-label={t('下一年', 'Next year')}
                      title={t('下一年', 'Next year')}
                    >
                      »
                    </button>
                  </div>
                </div>

                <div className="themed-date-cal-weekdays" aria-hidden="true">
                  {weekdaysHeader.map((wd) => (
                    <span key={wd}>{wd}</span>
                  ))}
                </div>

                <div className="themed-date-cal-grid" role="grid" aria-label={calendarMonthLabel}>
                  {calendarCells.map((cell) => (
                    <button
                      key={cell.iso}
                      type="button"
                      disabled={cell.disabled}
                      aria-pressed={cell.isSelected}
                      aria-label={cell.iso}
                      className={[
                        'themed-date-cal-day',
                        !cell.inCurrentMonth && 'is-outside',
                        cell.isToday && 'is-today',
                        cell.isSelected && 'is-selected',
                      ].filter(Boolean).join(' ')}
                      onClick={() => handleSelectCalendarDay(cell.parts, false)}
                      onDoubleClick={() => handleSelectCalendarDay(cell.parts, true)}
                    >
                      <span>{cell.parts.day}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="themed-date-wheel-stage">
                <div className="themed-date-wheel-highlight" aria-hidden="true" />
                <div className="themed-date-wheel-columns">
                  <WheelColumn
                    items={yearItems}
                    selectedValue={draft.year}
                    onSelect={updateYear}
                    ariaLabel={t('年份', 'Year')}
                  />
                  <WheelColumn
                    items={monthItems}
                    selectedValue={draft.month}
                    onSelect={updateMonth}
                    ariaLabel={t('月份', 'Month')}
                  />
                  <WheelColumn
                    items={dayItems}
                    selectedValue={draft.day}
                    onSelect={updateDay}
                    ariaLabel={t('日期', 'Day')}
                  />
                </div>
              </div>
            )}

            <div className="themed-date-foot">
              <button type="button" className="themed-date-quick-btn" onClick={handleToday}>
                {t('回到今天', 'Today')}
              </button>
              {canClear && (
                <button type="button" className="themed-date-quick-btn is-subtle" onClick={handleClear}>
                  {t('清除日期', 'Clear')}
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
