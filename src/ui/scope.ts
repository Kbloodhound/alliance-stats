/** 고른 버튼들을 실제 기간으로 바꾸고, 그 기간의 판정을 만든다. */
import {
  clipPeriods, coarseShare, computeRates, type Dataset, DEFAULT_PARAMS, fullHours, gridFacts, gridPeriods, infoAt, intervalPeriods, isPartial, judge,
  type Judgement, makePeriod, type Params, type Period, type Rates, type Row, type Tag, type Unit, type Verdict,
} from '../core/analysis';
import type { Metric } from '../core/schema';
import type { Season } from '../core/season';
import { DAY, dayStart, HOUR, monthStart, spanLabel, weekday } from '../core/time';
import type { Settings } from '../data/store';

export type RangeKey = '1d' | '3d' | '7d' | '30d' | 'week' | 'month' | 'all' | 'custom';
export const RANGES: [RangeKey, string][] = [
  ['1d', '최근 24시간'], ['3d', '최근 3일'], ['7d', '최근 7일'], ['30d', '최근 30일'], ['week', '이번 주'], ['month', '이번 달'], ['all', '전체'], ['custom', '직접 고르기']];
/** 지난 시즌에서는 '최근'과 '이번'이 그 시즌의 마지막을 뜻한다. */
export const rangeNames = (archived: boolean): [RangeKey, string][] => (archived ? RANGES.map(([k, n]) => [k, n.replace('최근', '마지막').replace('이번', '마지막')]) : RANGES);
export type UnitKey = 'auto' | 'interval' | 'h1' | 'h3' | 'h6' | 'd1' | 'd3' | 'd4' | 'w1' | 'm1' | 'whole' | 'custom';
export const UNITS: [UnitKey, string][] = [
  ['interval', '올린 파일마다'], ['h1', '1시간'], ['h3', '3시간'], ['h6', '6시간'], ['d1', '하루'], ['d3', '3일'], ['d4', '4일'], ['w1', '일주일'], ['m1', '한 달'],
  ['whole', '나누지 않기'], ['custom', '직접 입력']];
const UNIT_OF: Record<Exclude<UnitKey, 'auto' | 'custom'>, [Unit, number]> = {
  interval: ['interval', 1], h1: ['hour', 1], h3: ['hour', 3], h6: ['hour', 6], d1: ['day', 1], d3: ['day', 3], d4: ['day', 4], w1: ['week', 1], m1: ['month', 1], whole: ['whole', 1],
};

export type Sense = 'low' | 'mid' | 'high';
export const SENSES: [Sense, string][] = [['low', '적게'], ['mid', '보통'], ['high', '많이']];
export const SENSE_PARAMS: Record<Sense, Pick<Params, 'z' | 'minChangePct'>> = {
  low: { z: 4.5, minChangePct: 50 }, mid: { z: DEFAULT_PARAMS.z, minChangePct: DEFAULT_PARAMS.minChangePct }, high: { z: 2.5, minChangePct: 15 },
};

export interface Choice {
  range: RangeKey;
  start: number;
  end: number;
  unit: UnitKey;
  customN: number;
  customUnit: 'hour' | 'day';
  align: 'auto' | 'midnight' | 'range';
  metric: Metric;
  sense: Sense;
  /** 작은 변화 무시: null이면 민감도에 따른다 */
  minChange: number | null;
  history: number;
  mergeOps: boolean;
  compare: 'prev' | 'week' | 'custom';
  compareStart: number;
  compareEnd: number;
  /** 살펴볼 기간의 시작 시각. null이면 다 찬 것 중 가장 최근 */
  target: number | null;
  guilds: string[];
  stopHours: number;
  powerPct: number;
}
export const FIRST_CHOICE: Choice = {
  range: '7d', start: 0, end: 0, unit: 'auto', customN: 2, customUnit: 'day', align: 'auto', metric: '전공', sense: 'mid', minChange: null, history: DEFAULT_PARAMS.maxHistory,
  mergeOps: true, compare: 'prev', compareStart: 0, compareEnd: 0, target: null, guilds: [], stopHours: 48, powerPct: 10,
};

export interface Scope {
  start: number;
  end: number;
  unitKey: UnitKey;
  unit: Unit;
  grid: Period[];
  /** 조회 범위 안의 기간들 [grid에서의 위치, 범위로 자른 기간] */
  shown: [number, Period][];
  partial: boolean[];
  /** shown에서의 위치 */
  at: number;
  target: number;
  view: Period;
  compare: Period | null;
  compareName: string;
  params: Params;
  /** 파일 간격이 단위보다 길어 믿기 어려운 시간의 비율 */
  coarse: number;
  /** 이 화면에 필요한 가장 오래된 시각 */
  needs: number;
}

export function rangeOf(ds: { start: number; end: number }, c: Choice, s: Settings): [number, number] {
  const last = ds.end;
  switch (c.range) {
    case '1d': return [last - DAY, last];
    case '3d': return [last - 3 * DAY, last];
    case '7d': return [last - 7 * DAY, last];
    case '30d': return [last - 30 * DAY, last];
    case 'week': {
      const shifted = last - s.resetHour * HOUR;
      const begin = dayStart(shifted) - ((weekday(shifted) - s.resetDay + 7) % 7) * DAY + s.resetHour * HOUR;
      return [begin, begin + 7 * DAY];
    }
    case 'month': return [monthStart(last), monthStart(last, 1)];
    case 'all': return [ds.start, last];
    case 'custom': return [c.start, c.end];
  }
}

/** 단위를 직접 고르지 않았으면 기간 길이에 어울리는 것을 쓴다. */
export function autoUnit(hours: number): UnitKey {
  return hours <= 30 ? 'interval' : hours <= 4 * 24 ? 'h6' : hours <= 62 * 24 ? 'd1' : hours <= 400 * 24 ? 'w1' : 'm1';
}

/** season을 주면 시즌 경계를 넘는 부분은 잘라낸다. */
export function resolveScope(ds: Dataset, c: Choice, tags: Tag[], s: Settings, season?: Season): Scope | { error: string } {
  let [start, end] = rangeOf(ds, c, s);
  if (end <= start) return { error: '끝이 시작보다 뒤여야 해요. 기간을 다시 골라 주세요.' };
  if (end <= ds.start || start >= ds.end) return { error: '고른 기간에는 올라온 자료가 없어요. 다른 기간을 골라 주세요.' };
  const unitKey = c.unit === 'auto' ? autoUnit((end - start) / HOUR) : c.unit;
  const [unit, n] = unitKey === 'custom' ? [c.customUnit, Math.max(1, Math.floor(c.customN) || 1)] as [Unit, number] : UNIT_OF[unitKey as keyof typeof UNIT_OF];
  // '최근 …'은 마지막 파일 시각에서 거꾸로 나눠야 마지막 칸이 꽉 찬다.
  const align = c.align !== 'auto' ? c.align : c.range === 'all' ? 'midnight' : 'range';
  let grid: Period[];
  try {
    grid = unit === 'interval' ? intervalPeriods(ds.times, tags, c.mergeOps)
      : gridPeriods(ds.start, ds.end, unit, n, start, end, { align, weekReset: [s.resetDay, s.resetHour] });
  } catch (e) {
    return { error: (e as Error).message };
  }
  // 칸은 원래 기준대로 나눈 뒤에 자른다. 먼저 자르면 '최근 …'의 마지막 칸이 꽉 차지 않는다.
  if (season) [start, end] = [Math.max(start, season.after), Math.min(end, season.until)];
  const shown = clipPeriods(grid, start, end).filter(([, p]) => p.end > ds.start && p.start < ds.end);
  if (!shown.length) return { error: '이 기간에는 파일이 하나뿐이거나 없어서 비교할 수 없어요. 기간을 더 길게 골라 주세요.' };
  const partial = shown.map(([, p]) => isPartial(ds, p));
  let at = c.target === null ? -1 : shown.findIndex(([, p]) => p.fullStart <= c.target! && p.fullEnd > c.target!);
  if (at < 0) at = partial.lastIndexOf(false);
  if (at < 0) at = shown.length - 1;
  const [target, view] = shown[at];
  let compare: Period | null = null, compareName = '';
  if (c.compare === 'prev') { compare = grid[target - 1] ?? null; compareName = '바로 앞 기간'; }
  if (c.compare === 'week') { compare = makePeriod(view.start - 7 * DAY, view.end - 7 * DAY); compareName = '지난주 같은 때'; }
  if (c.compare === 'custom') { compare = c.compareEnd > c.compareStart ? makePeriod(c.compareStart, c.compareEnd) : null; compareName = '고른 기간'; }
  const hours = fullHours(view);
  const sense = SENSE_PARAMS[c.sense];
  const span = unit === 'interval' ? 14 * DAY : unit === 'whole' ? 0 : Math.min(c.history * hours * HOUR, 90 * DAY);
  return {
    start, end, unitKey, unit, grid, shown, partial, at, target, view, compare, compareName,
    params: { z: sense.z, minChangePct: c.minChange ?? sense.minChangePct, maxHistory: c.history, minHistory: DEFAULT_PARAMS.minHistory },
    coarse: unit === 'interval' || unit === 'whole' ? 0 : coarseShare(ds.times, start, end, hours),
    needs: Math.min(start - span, compare?.start ?? Infinity),
  };
}

export interface PersonRow extends Row {
  guild: string;
  power: number;
  rank: number;
  /** 비교 기간의 시간당 */
  before: number;
}
export interface Result extends Omit<Judgement, 'rows'> { rows: PersonRow[] }

/** 같은 자료와 같은 기간이면 계산을 다시 하지 않는다. */
const memory = new WeakMap<object, Map<string, unknown>>();
function once<T>(owner: object, key: string, make: () => T): T {
  let m = memory.get(owner);
  if (!m) memory.set(owner, m = new Map());
  if (!m.has(key)) m.set(key, make());
  return m.get(key) as T;
}

export const gridRates = (ds: Dataset, s: Scope, metric: Metric): Rates => once(s.grid, metric, () => computeRates(ds, metric, s.grid));
export const shownRates = (ds: Dataset, s: Scope, metric: Metric): Rates => once(s.shown, metric, () => computeRates(ds, metric, s.shown.map(([, p]) => p)));

export function judgeView(ds: Dataset, s: Scope, metric: Metric): Result {
  return once(s, `judge ${metric}`, () => {
    const v = s.view, clipped = v.start !== v.fullStart || v.end !== v.fullEnd;
    const j = judge(ds, s.grid, gridRates(ds, s, metric), s.target, s.params, v, clipped ? computeRates(ds, metric, [v]) : undefined);
    const before = s.compare ? computeRates(ds, metric, [s.compare]) : null;
    const index = new Map(ds.members.map((m, i) => [m, i]));
    const sorted = j.rows.map((r) => r.rate).sort((a, b) => b - a);
    const rank = new Map<number, number>();
    sorted.forEach((x, i) => { if (!rank.has(x)) rank.set(x, i + 1); });
    const when = Math.min(v.end, ds.end);
    return {
      ...j, rows: j.rows.map((r): PersonRow => {
        const info = infoAt(ds, r.member, when) ?? ds.records.get(r.member)![0];
        return { ...r, guild: info.guild, power: info.sheet.values[info.row * 9 + 8], rank: rank.get(r.rate)!, before: before ? before.rate[index.get(r.member)!] : NaN };
      }),
    };
  });
}

/** 보이는 기간마다의 판정(최근 100개까지). 그래프에 ▲▼를 찍는 데 쓴다. */
export function verdicts(ds: Dataset, s: Scope, metric: Metric): Map<string, Map<number, Verdict>> {
  return once(s, `verdicts ${metric}`, () => {
    const result = new Map<string, Map<number, Verdict>>(), facts = gridFacts(ds, s.grid), rates = gridRates(ds, s, metric);
    s.shown.forEach(([i], k) => {
      if (k < s.shown.length - 100 || s.partial[k]) return;
      for (const r of judge(ds, s.grid, rates, i, s.params, undefined, undefined, facts).rows) {
        if (r.verdict !== 'surge' && r.verdict !== 'drop') continue;
        if (!result.has(r.member)) result.set(r.member, new Map());
        result.get(r.member)!.set(k, r.verdict);
      }
    });
    return result;
  });
}

export const labelOf = (p: Period): string => spanLabel(p.start, p.end) + (p.kind === 'op' ? ` ⚔ ${p.name || '작계'}` : '');

const GUILD_ORDER = ['선발대', '일군단', '이군단', '삼군단'];
export const sortGuilds = (names: Iterable<string>): string[] => [...new Set(names)].sort((a, b) => {
  const k = (g: string) => (g === '없음' ? 99 : GUILD_ORDER.includes(g) ? GUILD_ORDER.indexOf(g) : 50);
  return k(a) - k(b) || a.localeCompare(b, 'ko');
});
