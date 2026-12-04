/** The 数据榜 filter bar: 大类 · 平台 · 榜单 · 日期, drawn from `/api/rank/options` like the console and desktop Muse. */
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { RankCategory, RankList, RankOptions, RankPlatform } from '../shared/rank';
import type { Platform } from '../shared/types';
import { BOARD_PRESETS, COLLECTED_PRESETS, DATE_PRESET_LABELS, rangeProblem, rangeText, shiftDates, type DateChoice, type DateRange } from './rank-dates';

/** Lists offered under a 大类: a board that holds one 大类 shows only when that 大类, or none, is chosen. */
export function listsFor(platform: RankPlatform, category: RankCategory | null): RankList[] {
  return platform.lists.filter(list => list.category === null || category === null || list.category === category);
}

/** Whether a list ranks by date (a board or the 抖音日增榜) rather than collecting works. */
export function ranksByDate(list: RankList): boolean {
  return list.kind === 'board' || list.kind === 'douyin-gain';
}

/** What the filter bar shows and reports; `shown` is the range on screen, which for 最新一天 is the board's latest day. */
export interface RankBarProps {
  options: RankOptions;
  platform: Platform;
  category: RankCategory | null;
  list: RankList | null;
  date: DateChoice;
  shown: DateRange | null;
  today: string;
  /** Text search across the platform is active; lists and dates wait until it is cleared. */
  locked?: boolean;
  dateNote?: ReactNode;
  onCategory: (category: RankCategory | null) => void;
  onPlatform: (platform: Platform) => void;
  onSearch: () => void;
  onList: (list: string) => void;
  onDate: (date: DateChoice) => void;
}

function CustomRange({ shown, maxDays, today, onApply }: { shown: DateRange | null; maxDays: number; today: string; onApply: (range: DateRange) => void }) {
  const [from, setFrom] = useState(shown?.from ?? today);
  const [to, setTo] = useState(shown?.to ?? today);
  useEffect(() => { if (shown) { setFrom(shown.from); setTo(shown.to); } }, [shown?.from, shown?.to]);
  const problem = from && to ? rangeProblem({ from, to }, maxDays) : '请选择开始和结束日期';
  return <form className="rank-custom" onSubmit={event => { event.preventDefault(); if (!problem) onApply({ from, to }); }}>
    <input type="date" aria-label="开始日期" value={from} max={today} onChange={event => setFrom(event.target.value)} />
    <span>至</span>
    <input type="date" aria-label="结束日期" value={to} max={today} onChange={event => setTo(event.target.value)} />
    <button className="button button-primary" type="submit" disabled={Boolean(problem)}>好</button>
    {problem && from && to && <span className="uncollected-note" role="alert">{problem}</span>}
  </form>;
}

/**
 * The platform row, in the options' order, with 抖音搜索 after the platforms.
 * @param searching Whether 抖音搜索 is open in place of a platform.
 */
export function PlatformRow({ options, platform, searching, onPlatform, onSearch }: { options: RankOptions; platform: Platform; searching: boolean; onPlatform: (platform: Platform) => void; onSearch: () => void }) {
  return <div className="rank-row">
    <span className="rank-label">平台</span>
    <div className="platform-tabs" role="group" aria-label="平台筛选">
      {options.platforms.map(item => <button key={item.id} type="button" className={!searching && platform === item.id ? 'active' : ''} aria-pressed={!searching && platform === item.id}
        onClick={() => onPlatform(item.id)}><span className={`platform-dot dot-${item.id}`} />{item.label}</button>)}
      <button type="button" className={`platform-tool${searching ? ' active' : ''}`} aria-pressed={searching} onClick={onSearch}><span className="platform-dot dot-douyin" />抖音搜索</button>
    </div>
  </div>;
}

/**
 * Draws the four rows. A board offers 最新一天 and ranges; 全部收录 offers 不限 and ranges by first-collected date.
 * The arrows move the shown range by its own length; a moved range becomes 自选.
 */
export function RankBar({ options, platform, category, list, date, shown, today, locked = false, dateNote, onCategory, onPlatform, onSearch, onList, onDate }: RankBarProps) {
  const current = options.platforms.find(item => item.id === platform);
  const lists = current ? listsFor(current, category) : [];
  const board = list ? ranksByDate(list) : false;
  const presets = board ? BOARD_PRESETS : COLLECTED_PRESETS;
  const earlier = shown ? shiftDates(shown, -1) : null;
  const later = shown ? shiftDates(shown, 1) : null;
  const canLater = Boolean(later && later.to <= today);
  const rangeLabel = shown ? (date.preset === 'latest' ? `最新采集日 ${shown.from}` : rangeText(shown)) : board ? '正在读取最新采集日' : '不限收录日期';
  return <div className="rank-bar" data-testid="rank-bar">
    <div className="rank-row">
      <span className="rank-label">大类</span>
      <div className="segmented" role="group" aria-label="大类筛选">
        {[{ id: null, label: '全部', hint: null }, ...options.categories].map(item => <button key={item.id ?? 'all'} type="button" title={item.hint ?? undefined}
          className={category === item.id ? 'active' : ''} aria-pressed={category === item.id} disabled={!current?.categories} onClick={() => onCategory(item.id)}>{item.label}</button>)}
      </div>
      {current && !current.categories && <span className="muted small">这个平台没有大类</span>}
    </div>
    <PlatformRow options={options} platform={platform} searching={false} onPlatform={onPlatform} onSearch={onSearch} />
    <div className="rank-row">
      <span className="rank-label">榜单</span>
      {lists.length > 16
        ? <select className="board-select" aria-label="榜单筛选" value={list?.id ?? ''} disabled={locked} onChange={event => onList(event.target.value)}>{lists.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
        : <div className="board-chips" role="group" aria-label="榜单筛选">{lists.map(item => <button key={item.id} type="button" className={`board-chip${list?.id === item.id ? ' active' : ''}`}
          title={item.id === item.label ? undefined : item.id} aria-pressed={list?.id === item.id} disabled={locked} onClick={() => onList(item.id)}>{item.label}</button>)}</div>}
    </div>
    <div className="rank-row">
      <span className="rank-label">日期</span>
      <div className="board-chips" role="group" aria-label="日期筛选">
        {presets.map(preset => <button key={preset} type="button" className={`board-chip${date.preset === preset ? ' active' : ''}`} aria-pressed={date.preset === preset} disabled={locked}
          onClick={() => onDate(preset === 'custom' ? { preset, ...(shown ?? { from: today, to: today }) } : { preset })}>{DATE_PRESET_LABELS[preset]}</button>)}
      </div>
      <div className="rank-dates">
        <button type="button" className="icon-button" aria-label="往前" disabled={locked || !earlier} onClick={() => earlier && onDate({ preset: 'custom', ...earlier })}><ChevronLeft size={15} /></button>
        <span className="rank-range" data-testid="rank-range">{rangeLabel}</span>
        <button type="button" className="icon-button" aria-label="往后" disabled={locked || !canLater} onClick={() => later && canLater && onDate({ preset: 'custom', ...later })}><ChevronRight size={15} /></button>
        {dateNote}
      </div>
      {date.preset === 'custom' && !locked && <CustomRange shown={shown} maxDays={options.maxRangeDays} today={today} onApply={range => onDate({ preset: 'custom', ...range })} />}
    </div>
  </div>;
}
