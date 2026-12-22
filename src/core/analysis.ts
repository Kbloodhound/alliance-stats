/**
 * 수급량 계산과 급증/급감 판정. 화면과 저장소를 모르는 순수 함수만 둔다.
 *
 * - 수급량 = 누적값의 차이. 파일 사이는 일정하게 쌓였다고 보고 나눈다.
 * - 회원마다 누적 수급량 곡선 gain(t)와 유효 시간 곡선 covered(t)를 만들어 두면
 *   어떤 기간이든 수급량과 관측 시간이 두 점의 차이로 바로 나온다.
 * - 누적값이 줄어든 구간은 두 곡선이 모두 멈춰 있으므로 수급량과 시간에서 함께 빠진다.
 *
 * 첫 버전(Python)과 같은 답이 나오는지 tests/unit/parity.test.ts가 확인한다.
 */
import { compareText, type Sheet } from './parse';
import { type Metric, METRICS, totalCol, WIDTH } from './schema';
import { DAY, dayStart, HOUR, monthStart, weekday } from './time';

const FULL_RATIO = 0.98; // 98% 이상 관측되면 다 찬 기간으로 본다
const MIN_COVERAGE = 0.5; // 회원이 절반 이상 관측돼야 판정에 쓴다
const RESOLUTION_SLACK = 1.25; // 파일 간격이 기간 길이의 1.25배를 넘으면 너무 잘게 나눈 값
const MIN_PEERS = 8; // 동맹 전체와 비교하는 데 필요한 최소 인원
const MIN_JUDGE_HOURS = 10 / 60; // 이보다 짧으면 시간당 값이 크게 튀므로 판정하지 않는다
const MAX_PERIODS = 20000;

export type Kind = '' | 'op' | 'between';
export interface Tag { start: number; end: number; kind: Exclude<Kind, ''>; name: string }
export interface Link { oldName: string; newName: string; at: number }
export interface Snapshot { t: number; sheet: Sheet }

// ------------------------------------------------------------ 자료 준비
export interface Series { t: Float64Array; gain: Float64Array; covered: Float64Array; lengths: Float64Array }

/** 파일 하나에 적힌 회원 한 명 */
export interface Rec {
  t: number;
  /** 몇 번째 파일인가 */
  k: number;
  member: string;
  name: string;
  guild: string;
  state: string;
  sheet: Sheet;
  row: number;
}
export const value = (r: Rec, col: number) => r.sheet.values[r.row * WIDTH + col];

export interface Dataset {
  times: number[];
  members: string[];
  /** 회원별 기록(시각순) */
  records: Map<string, Rec[]>;
  series: Record<Metric, Map<string, Series>>;
  /** 동맹 전체의 누적값이 함께 줄어든 구간 */
  resets: [number, number][];
  /** 두 이름이 같은 파일에 함께 있어 적용하지 않은 연결 */
  linkConflicts: string[];
  start: number;
  end: number;
}

/** 확인된 닉네임 변경을 반영한다. 옛 이름은 바뀐 시각 이전 기록에만 적용한다. */
function resolver(links: Link[]): (name: string, when: number) => string {
  const table = new Map<string, Link[]>();
  for (const l of [...links].sort((a, b) => a.at - b.at)) table.set(l.oldName, [...(table.get(l.oldName) ?? []), l]);
  return (name, when) => {
    for (;;) { // A→B→C처럼 이어진 변경. 시각이 항상 커지므로 반드시 끝난다.
      const step = table.get(name)?.find((l) => l.at > when);
      if (!step) return name;
      name = step.newName;
      when = step.at;
    }
  };
}

/** 이웃한 두 파일에 모두 있는 사람 중 절반 이상의 값이 함께 줄어든 구간 */
export function commonDrops(records: Map<string, Rec[]>, times: number[], col: number, share = 0.5, minPeople = 5): [number, number][] {
  const size = new Int32Array(times.length), drop = new Int32Array(times.length);
  for (const list of records.values()) {
    for (let i = 1; i < list.length; i++) {
      const a = value(list[i - 1], col), k = list[i].k;
      if (list[i - 1].k !== k - 1 || !(a > 0)) continue;
      size[k]++;
      if (value(list[i], col) < a) drop[k]++;
    }
  }
  const result: [number, number][] = [];
  for (let k = 1; k < times.length; k++) {
    if (size[k] >= minPeople && drop[k] / size[k] >= share) result.push([times[k - 1], times[k]]);
  }
  return result;
}

function makeSeries(t: Float64Array, v: Float64Array, resets: [number, number][]): Series {
  const n = Math.max(v.length - 1, 0);
  const lengths = new Float64Array(n), gain = new Float64Array(v.length), covered = new Float64Array(v.length);
  const bad = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    lengths[i] = t[i + 1] - t[i];
    if (v[i + 1] >= v[i]) continue;
    bad[i] = 1;
    // 파일 하나만 잘못된 경우, 되돌아오는 구간이 가짜 급증이 되지 않게 함께 뺀다.
    if (i + 2 < v.length && v[i + 2] >= v[i]) bad[i + 1] = 1; // 잠깐 작아졌다가 회복
    else if (i >= 1 && v[i + 1] >= v[i - 1]) bad[i - 1] = 1; // 잠깐 커졌다가 회복
  }
  for (const [a, b] of resets) for (let i = 0; i < n; i++) if (t[i] <= a && t[i + 1] >= b) bad[i] = 1;
  for (let i = 0; i < n; i++) {
    gain[i + 1] = gain[i] + (bad[i] ? 0 : v[i + 1] - v[i]);
    covered[i + 1] = covered[i] + (bad[i] ? 0 : lengths[i]);
  }
  return { t, gain, covered, lengths };
}

export function buildDataset(snapshots: Snapshot[], links: Link[] = []): Dataset | null {
  if (!snapshots.length) return null;
  const snaps = [...snapshots].sort((a, b) => a.t - b.t);
  const times = snaps.map((s) => s.t);
  const resolve = resolver(links);
  const all: Rec[][] = snaps.map(({ t, sheet }, k) => sheet.names.map((name, row) => ({
    t, k, name, member: links.length ? resolve(name, t) : name, guild: sheet.guilds[row], state: sheet.states[row], sheet, row,
  })));
  // 같은 파일에 두 이름이 함께 있으면 서로 다른 사람이므로 그 연결은 쓰지 않는다.
  const conflicts = new Set<string>();
  if (links.length) {
    for (const recs of all) {
      const seen = new Set<string>();
      for (const r of recs) (seen.has(r.member) ? conflicts : seen).add(r.member);
    }
    for (const recs of all) for (const r of recs) if (conflicts.has(r.member)) r.member = r.name;
  }
  const grouped = new Map<string, Rec[]>();
  for (const recs of all) {
    for (const r of recs) {
      const list = grouped.get(r.member);
      if (list) list.push(r);
      else grouped.set(r.member, [r]);
    }
  }
  const members = [...grouped.keys()].sort(compareText);
  const records = new Map(members.map((m) => [m, grouped.get(m)!]));
  const found = new Map<string, [number, number]>();
  for (const m of METRICS) for (const pair of commonDrops(records, times, totalCol(m))) found.set(pair.join(), pair);
  const resets = [...found.values()].sort((a, b) => a[0] - b[0]);
  const resetHours = resets.map(([a, b]) => [a / HOUR, b / HOUR] as [number, number]);
  const series = Object.fromEntries(METRICS.map((m) => [m, new Map<string, Series>()])) as Dataset['series'];
  for (const [member, list] of records) {
    const t = Float64Array.from(list, (r) => r.t / HOUR);
    for (const m of METRICS) series[m].set(member, makeSeries(t, Float64Array.from(list, (r) => value(r, totalCol(m))), resetHours));
  }
  return { times, members, records, series, resets, linkConflicts: [...conflicts].sort(compareText), start: times[0], end: times[times.length - 1] };
}

/** 그 시각까지의 마지막 기록 */
export function infoAt(ds: Dataset, member: string, when: number): Rec | undefined {
  const list = ds.records.get(member) ?? [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i].t <= when) return list[i];
  return undefined;
}
export const latest = (ds: Dataset): Rec[] => ds.members.map((m) => ds.records.get(m)!.at(-1)!).filter((r) => r.t === ds.end);

// ------------------------------------------------------------ 기간 나누기
export interface Period {
  /** 조회 범위로 잘린 뒤의 시작과 끝 */
  start: number;
  end: number;
  /** 잘리기 전 전체 */
  fullStart: number;
  fullEnd: number;
  kind: Kind;
  name: string;
}
export const fullHours = (p: Period) => (p.fullEnd - p.fullStart) / HOUR;

export function makePeriod(a: number, b: number, kind: Kind = '', name = ''): Period {
  if (b <= a) throw new Error('끝 시각이 시작 시각보다 뒤여야 해요.');
  return { start: a, end: b, fullStart: a, fullEnd: b, kind, name };
}

/** 구간 전체가 들어가는 꼬리표 */
export const tagOf = (tags: Tag[], a: number, b: number) => tags.find((t) => t.start <= a && t.end >= b);

/** 연속한 두 파일 사이의 모든 구간. mergeOps면 한 작계로 묶은 구간들을 하나로 합친다. */
export function intervalPeriods(times: number[], tags: Tag[] = [], mergeOps = false): Period[] {
  const result: Period[] = [];
  let last: Tag | undefined;
  for (let i = 1; i < times.length; i++) {
    const tag = tagOf(tags, times[i - 1], times[i]);
    const start = mergeOps && tag?.kind === 'op' && last === tag ? result.pop()!.start : times[i - 1];
    result.push(makePeriod(start, times[i], tag?.kind ?? '', tag?.name ?? ''));
    last = tag;
  }
  return result;
}

export type Unit = 'interval' | 'hour' | 'day' | 'week' | 'month' | 'whole';
export interface GridOptions {
  /** midnight: 자정부터 나눈다. range: 조회 시작 시각부터 나눈다. */
  align?: 'midnight' | 'range';
  /** [요일(월=0), 시] */
  weekReset?: [number, number];
}

/** 달력에 맞춰 나눈 기간. 조회 범위 앞쪽(평소값 계산용)까지 같은 간격으로 만든다. */
export function gridPeriods(dataStart: number, dataEnd: number, unit: Exclude<Unit, 'interval'>, n: number, start: number, end: number,
  { align = 'midnight', weekReset = [0, 0] }: GridOptions = {}): Period[] {
  if (!(n >= 1)) throw new Error('1 이상의 수를 넣어 주세요.');
  if (end <= start) throw new Error('끝 시각이 시작 시각보다 뒤여야 해요.');
  let stop = Math.max(end, dataEnd);
  const begin = Math.min(dataStart, start);
  const edges: number[] = [];
  if (unit === 'month') {
    for (let k = 0; ; k++) {
      edges.push(monthStart(begin, k));
      if (edges[k] >= stop) break;
    }
  } else {
    let anchor: number, step: number;
    if (unit === 'week') {
      anchor = dayStart(start) - (weekday(start) - weekReset[0]) * DAY + weekReset[1] * HOUR;
      step = 7 * DAY * n;
    } else if (unit === 'whole') {
      anchor = start;
      step = end - start;
      stop = end;
    } else {
      anchor = align === 'range' ? start : dayStart(start);
      step = (unit === 'hour' ? HOUR : DAY) * n;
    }
    const first = anchor - Math.ceil(Math.max((anchor - begin) / step, 0)) * step;
    const count = Math.ceil((stop - first) / step);
    if (count > MAX_PERIODS) throw new Error('너무 잘게 나눴어요. 단위를 크게 하거나 기간을 줄여 주세요.');
    for (let i = 0; i <= count; i++) edges.push(first + step * i);
  }
  return edges.slice(1).map((b, i) => makePeriod(edges[i], b));
}

/** 조회 범위와 겹치는 기간만 [grid에서의 위치, 범위로 자른 기간]으로 돌려준다. */
export function clipPeriods(grid: Period[], start: number, end: number): [number, Period][] {
  return grid.flatMap((p, i): [number, Period][] => p.start < end && p.end > start
    ? [[i, { ...p, start: Math.max(p.start, start), end: Math.min(p.end, end) }]] : []);
}

/** 조회 범위나 자료 범위에 걸려 다 차지 않은 기간인가 */
export function isPartial(ds: Dataset, p: Period): boolean {
  return (Math.min(p.end, ds.end) - Math.max(p.start, ds.start)) / HOUR < FULL_RATIO * fullHours(p);
}

// ------------------------------------------------------------ 수급량 표
/** 행 = 회원, 열 = 기간. [행 * cols + 열] */
export interface Rates {
  cols: number;
  /** 관측된 시간 동안의 수급량. 관측이 없으면 NaN */
  gain: Float64Array;
  covered: Float64Array;
  /** 시간당 수급량 */
  rate: Float64Array;
  /** 경계에 파일이 없어 나눠 계산한 값인가 */
  estimated: Uint8Array;
  /** 기간과 겹치는 가장 긴 파일 간격(시간) */
  gap: Float64Array;
}

/** t[i] < x 인 개수(left) 또는 t[i] <= x 인 개수(right) */
function search(t: Float64Array, x: number, right = false): number {
  let lo = 0, hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (right ? t[mid] <= x : t[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const clip = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);

/** 범위 밖에서는 끝값을 유지한다. 차이가 0이 되므로 없는 자료를 지어내지 않는다. */
function interpolate(x: number, t: Float64Array, v: Float64Array): number {
  const i = search(t, x, true);
  if (i === 0) return v[0];
  if (i >= t.length) return v[t.length - 1];
  return v[i - 1] + ((v[i] - v[i - 1]) / (t[i] - t[i - 1])) * (x - t[i - 1]);
}

export function computeRates(ds: Dataset, metric: Metric, periods: Period[], members = ds.members): Rates {
  const cols = periods.length, size = members.length * cols, tolerance = 1 / 60;
  const r: Rates = {
    cols, gain: new Float64Array(size).fill(NaN), covered: new Float64Array(size), rate: new Float64Array(size).fill(NaN),
    estimated: new Uint8Array(size), gap: new Float64Array(size).fill(NaN),
  };
  const starts = periods.map((p) => p.start / HOUR), ends = periods.map((p) => p.end / HOUR);
  members.forEach((name, row) => {
    const s = ds.series[metric].get(name)!;
    const { t, lengths } = s;
    if (t.length < 2) return;
    const off = (edge: number) => {
      if (!(edge > t[0] && edge < t[t.length - 1])) return false;
      const near = clip(search(t, edge), 1, t.length - 1);
      return Math.min(Math.abs(t[near] - edge), Math.abs(t[near - 1] - edge)) > tolerance;
    };
    for (let j = 0; j < cols; j++) {
      const a = starts[j], b = ends[j], at = row * cols + j;
      const covered = interpolate(b, t, s.covered) - interpolate(a, t, s.covered);
      r.covered[at] = covered;
      if (covered <= 1e-9) continue;
      r.gain[at] = interpolate(b, t, s.gain) - interpolate(a, t, s.gain);
      r.rate[at] = r.gain[at] / covered;
      r.estimated[at] = off(a) || off(b) ? 1 : 0;
      const lo = clip(search(t, a + tolerance, true) - 1, 0, lengths.length - 1);
      const hi = Math.max(clip(search(t, b - tolerance) - 1, 0, lengths.length - 1), lo);
      let gap = 0;
      for (let i = lo; i <= hi; i++) gap = Math.max(gap, lengths[i]);
      r.gap[at] = gap;
    }
  });
  return r;
}

// ------------------------------------------------------------ 평소값으로 쓸 지난 기간 고르기
export interface Params {
  /** 작을수록 많이 잡는다 */
  z: number;
  /** 최소 변화량: 동맹의 평소 시간당 가운데값의 몇 % */
  minChangePct: number;
  maxHistory: number;
  minHistory: number;
}
export const DEFAULT_PARAMS: Params = { z: 3.5, minChangePct: 30, maxHistory: 12, minHistory: 4 };

/** 기간마다 한 번만 계산해 두는 값 */
export interface GridFacts { length: number[]; middle: number[]; full: boolean[]; kind: Kind[] }

export function gridFacts(ds: Dataset, grid: Period[]): GridFacts {
  return {
    length: grid.map(fullHours),
    middle: grid.map((p) => ((p.fullStart + p.fullEnd) / 2 / HOUR) % 24),
    full: grid.map((p) => !isPartial(ds, p)),
    kind: grid.map((p) => p.kind),
  };
}

export interface Basis {
  /** 고른 기간의 위치 */
  chosen: number[];
  kind: Kind;
  /** 같은 종류의 기록이 모자라 전체와 비교했는가 */
  kindShort: boolean;
  /** time: 비슷한 길이와 시간대, length: 비슷한 길이, any: 나머지 포함 */
  tier: 'time' | 'length' | 'any';
  varied: boolean;
}

/**
 * 앞선 기간 중 비슷한 조건의 것을 최근 순으로 고른다.
 * 긴 구간은 쉬는 시간이 섞여 평균이 낮아지고, 새벽과 저녁은 원래 활동량이 다르다.
 * 그래서 종류 → 길이 → 시간대가 비슷한 구간부터 쓰고, 모자라면 조건을 하나씩 푼다.
 */
export function chooseBaseline(facts: GridFacts, target: number, params: Params): Basis {
  const length = facts.length[target], kind = facts.kind[target];
  let past: number[] = [];
  for (let i = 0; i < target; i++) if (facts.full[i]) past.push(i);
  let kindShort = false;
  if (kind) {
    const same = past.filter((i) => facts.kind[i] === kind);
    if (same.length >= params.minHistory) past = same;
    else kindShort = true;
  }
  const ratio = (i: number) => facts.length[i] / length;
  const closeLength = (i: number) => ratio(i) >= 0.4 && ratio(i) <= 2.5;
  const closeTime = (i: number) => {
    const away = Math.abs(facts.middle[i] - facts.middle[target]);
    return Math.min(away, 24 - away) <= 3;
  };
  const varied = past.some((i) => Math.abs(ratio(i) - 1) > 0.2);
  const inDay = length < 20;
  const tiers: [Basis['tier'], (i: number) => boolean][] = [];
  if (inDay) tiers.push(['time', (i) => closeLength(i) && closeTime(i)]);
  if (varied || inDay) tiers.push(['length', closeLength]);
  tiers.push(['any', () => true]);
  let tier: Basis['tier'] = 'any', chosen: number[] = [];
  for (const [name, test] of tiers) {
    tier = name;
    chosen = past.filter(test);
    if (chosen.length >= params.minHistory) break;
  }
  return { chosen: chosen.slice(-params.maxHistory), kind, kindShort, tier, varied };
}

// ------------------------------------------------------------ 급증/급감 판정
const ascending = (a: number, b: number) => a - b;
/** NaN을 뺀 가운데값. 값이 없으면 NaN */
export function median(values: ArrayLike<number>): number {
  const v = Float64Array.from(values).filter((x) => !Number.isNaN(x)).sort(ascending);
  const h = v.length >> 1;
  return !v.length ? NaN : v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
}

/** [가운데값, 튀는 값에 강한 표준편차]. 편차의 가운데값이 0이면 평균 편차로 대신한다. */
function robustSigma(history: number[]): [number, number] {
  const med = median(history);
  const dev = history.filter((x) => !Number.isNaN(x)).map((x) => Math.abs(x - med));
  if (!dev.length) return [NaN, 0];
  const mad = median(dev);
  return [med, mad > 0 ? 1.4826 * mad : 1.2533 * (dev.reduce((a, b) => a + b, 0) / dev.length)];
}

/**
 * surge/drop: 본인 평소와도, 동맹 전체의 변화와도 크게 다르다.
 * allUp/allDown: 본인 평소와는 다르지만 다들 함께 변했다.
 * relUp/relDown: 남들과는 크게 다르지만 본인 평소와의 차이는 기준에 못 미친다.
 */
export type Verdict = 'surge' | 'drop' | 'allUp' | 'allDown' | 'relUp' | 'relDown' | 'normal' | 'lack' | 'partial';
export type Note = '' | 'history' | 'peers' | 'coarse' | 'coverage' | 'short' | 'partial';

export interface Row {
  member: string;
  gain: number;
  rate: number;
  usual: number;
  /** 평소 대비 % */
  change: number;
  history: number;
  zSelf: number;
  zAlly: number;
  /** 동맹 전체가 변한 만큼 따라갔다면 나왔을 값 */
  expected: number;
  verdict: Verdict;
  note: Note;
  covered: number;
  estimated: boolean;
  coarse: boolean;
}
export interface Judgement {
  rows: Row[];
  basis: Basis;
  /** 동맹의 평소 대비 변화율 가운데값(%) */
  allyChange: number;
  /** 적용된 최소 변화량(시간당) */
  floor: number;
}

/**
 * grid[target] 기간에서 회원별 급증/급감을 판정한다. 두 기준을 모두 넘어야 급증/급감이다.
 * view/viewRates: 조회 범위로 잘린 기간을 보여줄 때 쓴다(판정 없이 수치만).
 */
export function judge(ds: Dataset, grid: Period[], rates: Rates, target: number, params: Params,
  view?: Period, viewRates?: Rates, facts = gridFacts(ds, grid)): Judgement {
  const period = view ?? grid[target], hours = fullHours(period);
  const partial = isPartial(ds, period);
  const now = viewRates ?? rates, col = viewRates ? 0 : target;
  const basis = chooseBaseline(facts, target, params);
  const longEnough = hours >= MIN_JUDGE_HOURS;
  const people = ds.members.map((member, m) => {
    const at = m * now.cols + col;
    const history = basis.chosen.map((i) => {
      const k = m * rates.cols + i, len = fullHours(grid[i]);
      return rates.covered[k] >= MIN_COVERAGE * len && rates.gap[k] <= RESOLUTION_SLACK * len ? rates.rate[k] : NaN;
    });
    // 제곱근 눈금: 원래 눈금에서는 0까지 떨어져도 기준을 넘지 못해 급감을 놓친다.
    // 활동이 많은 사람일수록 편차가 커지는 현상도 줄어든다.
    const [root, sigma] = robustSigma(history.map(Math.sqrt));
    const y = now.rate[at], n = history.filter(Number.isFinite).length;
    const enoughTime = now.covered[at] >= MIN_COVERAGE * hours, fine = now.gap[at] <= RESOLUTION_SLACK * hours;
    return {
      member, y, at, n, root, sigma, med: median(history), enoughTime, fine,
      ok: Number.isFinite(y) && enoughTime && fine && n >= params.minHistory && longEnough && !partial,
      zSelf: NaN, zAlly: NaN, expected: NaN,
    };
  });

  // 최소 변화량: 활동이 적은 사람의 작은 숫자가 큰 비율로 잡히지 않게 한다.
  let typical = people.map((p) => p.med).filter((x) => x > 0);
  if (!typical.length) typical = people.map((p) => p.y).filter((x) => x > 0);
  const floor = typical.length ? (median(typical) * params.minChangePct) / 100 : 0;

  // 기록이 몇 개 안 될 때 편차가 우연히 작아지는 것을 막는 하한들
  const relative = people.filter((p) => p.ok && p.root > 0).map((p) => p.sigma / p.root);
  const common = relative.length ? median(relative) : 0;
  for (const p of people) {
    const sigma = Math.max(p.sigma, 0.075 * p.root, common * p.root, 0.38 * Math.sqrt(floor));
    if (p.ok && sigma > 0) p.zSelf = (Math.sqrt(p.y) - p.root) / sigma;
  }

  const active = people.filter((p) => p.ok && (p.med > 0 || p.y > 0));
  let allyChange = NaN;
  if (active.length >= MIN_PEERS && floor > 0) {
    const ratio = active.map((p) => Math.log((p.y + floor) / (p.med + floor)));
    const center = median(ratio);
    const spread = Math.max(1.4826 * median(ratio.map((x) => Math.abs(x - center))), 0.12);
    active.forEach((p, i) => {
      p.zAlly = (ratio[i] - center) / spread;
      p.expected = Math.max((p.med + floor) * Math.exp(center) - floor, 0);
    });
    allyChange = median(active.map((p) => (p.med > 0 ? (p.y / p.med - 1) * 100 : NaN)));
  }

  const isActive = new Set(active);
  const rows = people.filter((p) => Number.isFinite(p.y)).map((p): Row => {
    const peers = Number.isFinite(p.zAlly);
    let verdict: Verdict = !p.ok || (isActive.has(p) && !peers) ? 'lack' : 'normal';
    if (peers) {
      for (const [sign, both, everyone, only] of [[1, 'surge', 'allUp', 'relUp'], [-1, 'drop', 'allDown', 'relDown']] as const) {
        const bySelf = sign * p.zSelf >= params.z && sign * (p.y - p.med) >= floor;
        const byAlly = sign * p.zAlly >= params.z && sign * (p.y - p.expected) >= floor;
        if (bySelf || byAlly) verdict = bySelf && byAlly ? both : bySelf ? everyone : only;
      }
    }
    let note: Note = '';
    if (p.n < params.minHistory) note = 'history';
    if (isActive.has(p) && !peers) note = 'peers';
    if (!p.fine) note = 'coarse';
    if (!p.enoughTime) note = 'coverage';
    if (!longEnough) note = 'short';
    if (partial) { note = 'partial'; verdict = 'partial'; }
    return {
      member: p.member, gain: now.gain[p.at], rate: p.y, usual: p.med, change: p.med > 0 ? (p.y / p.med - 1) * 100 : NaN,
      history: p.n, zSelf: p.zSelf, zAlly: p.zAlly, expected: p.expected, verdict, note, covered: now.covered[p.at],
      estimated: !!now.estimated[p.at], coarse: !p.fine,
    };
  });
  return { rows, basis, allyChange, floor };
}

// ------------------------------------------------------------ 하루 중 시간대 분포
export interface HourSlot { from: number; to: number; rate: number; /** 관측 시간 중 파일 간격이 충분히 촘촘했던 비율 */ trusted: number }

/** 조회 범위를 하루 중 시간대로 접어 시간당 수급량을 구한다. */
export function hourProfile(ds: Dataset, metric: Metric, start: number, end: number, slot = 3, members = ds.members): HourSlot[] {
  start = Math.max(start, ds.start);
  end = Math.min(end, ds.end);
  if (end <= start) return [];
  const pieces = clipPeriods(gridPeriods(start, end, 'hour', slot, start, end), start, end).map(([, p]) => p);
  const r = computeRates(ds, metric, pieces, members);
  const sums = Array.from({ length: Math.ceil(24 / slot) }, () => ({ gain: 0, total: 0, good: 0 }));
  for (let at = 0; at < r.gain.length; at++) {
    const p = pieces[at % r.cols], s = sums[Math.floor(Math.floor((p.fullStart % DAY) / HOUR) / slot)];
    s.total += r.covered[at];
    if (r.gap[at] <= slot * RESOLUTION_SLACK) s.good += r.covered[at];
    if (!Number.isNaN(r.gain[at])) s.gain += r.gain[at];
  }
  return sums.map((s, i) => ({
    from: i * slot, to: Math.min((i + 1) * slot, 24), rate: s.total > 0 ? s.gain / s.total : NaN, trusted: s.total > 0 ? s.good / s.total : NaN,
  }));
}

/** 파일 간격의 가운데값(시간) */
export const typicalGap = (times: number[]) => median(times.slice(1).map((t, i) => (t - times[i]) / HOUR));

/** 조회 범위 중 파일 간격이 기간 단위보다 긴 시간의 비율(0~1) */
export function coarseShare(times: number[], start: number, end: number, hours: number): number {
  const a = Math.max(start, times[0]), b = Math.min(end, times[times.length - 1]);
  if (b <= a) return 0;
  let sum = 0;
  for (let i = 1; i < times.length; i++) {
    if ((times[i] - times[i - 1]) / HOUR > hours * RESOLUTION_SLACK) sum += Math.max(Math.min(times[i], b) - Math.max(times[i - 1], a), 0);
  }
  return sum / (b - a);
}
