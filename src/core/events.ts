/** 특이사항 찾기와 작계 관련 계산. 순수 함수만 둔다. */
import {
  commonDrops, computeRates, type Dataset, infoAt, intervalPeriods, type Kind, makePeriod, type Period, type Rates, type Rec, type Tag, tagOf, value,
} from './analysis';
import { compareText } from './parse';
import { METRICS, POWER_COL, totalCol } from './schema';
import { DAY, dayStart, HOUR, MIN, weekday } from './time';

export type EventType = '활동 중단' | '활동 재개' | '신규' | '복귀' | '이탈' | '누적값 감소' | '시즌 초기화 의심' | '문벌 변경' | '세력치 급변';
export interface GameEvent { t: number; member: string; guild: string; type: EventType; detail: string }

const num = (x: number) => Math.round(x).toLocaleString('ko-KR');

export interface EventOptions { stopHours?: number; powerPct?: number; powerMin?: number }

/** 전체 기간의 특이사항을 최근 순으로 모은다. */
export function findEvents(ds: Dataset, { stopHours = 48, powerPct = 10, powerMin = 1000 }: EventOptions = {}): GameEvent[] {
  const events: GameEvent[] = [];
  if (ds.times.length < 2) return events;
  const add = (t: number, r: Rec, type: EventType, detail: string) => events.push({ t, member: r.member, guild: r.guild, type, detail });
  for (const [, b] of ds.resets) {
    events.push({ t: b, member: '', guild: '', type: '시즌 초기화 의심', detail: '절반이 넘는 사람의 총량이 함께 줄었어요. 이 구간은 계산에서 뺐어요.' });
  }
  const lastFile = ds.times.length - 1;
  for (const list of ds.records.values()) {
    if (list[0].k > 0) add(list[0].t, list[0], '신규', '앞선 파일에 없던 사람이에요.');
    list.forEach((r, i) => {
      const p = list[i - 1], next = list[i + 1];
      if (r.k < lastFile && next?.k !== r.k + 1) add(ds.times[r.k + 1], r, '이탈', '이 파일부터 명단에 없어요.');
      if (!p) return;
      if (r.k - p.k > 1) add(r.t, r, '복귀', '명단에 없다가 다시 나타났어요.');
      const inReset = ds.resets.some(([a, b]) => p.t <= a && r.t >= b);
      if (!inReset) {
        for (const m of METRICS) {
          const a = value(p, totalCol(m)), b = value(r, totalCol(m));
          if (b < a) add(r.t, r, '누적값 감소', `${m}총량이 ${num(a)} → ${num(b)}로 줄었어요. 파일이 이상한 것으로 보고 계산에서 뺐어요.`);
        }
      }
      if (r.guild !== p.guild) add(r.t, r, '문벌 변경', `${p.guild} → ${r.guild}`);
      const a = value(p, POWER_COL), b = value(r, POWER_COL), pct = ((b - a) / a) * 100;
      if (a > 0 && Math.abs(b - a) >= powerMin && Math.abs(pct) >= powerPct) {
        add(r.t, r, '세력치 급변', `세력치 ${num(a)} → ${num(b)} (${pct > 0 ? '+' : ''}${pct.toFixed(0)}%)`);
      }
    });
  }
  for (const run of idleRuns(ds)) {
    if (run.hours < stopHours || !run.activeBefore) continue;
    const base = { member: run.member, guild: run.guild };
    if (run.end !== null) events.push({ ...base, t: run.end, type: '활동 재개', detail: `${dayCount(run.hours)} 쉬었다가 다시 움직였어요.` });
    else if (run.last === ds.end) events.push({ ...base, t: run.start, type: '활동 중단', detail: '이때부터 네 가지 총량이 모두 그대로예요.' });
  }
  return events.sort((a, b) => b.t - a.t || compareText(a.type, b.type) || compareText(a.member, b.member));
}
const dayCount = (h: number) => (h >= 24 ? `${Math.floor(h / 24)}일` : `${Math.floor(h)}시간`);

export interface IdleRun {
  member: string;
  guild: string;
  start: number;
  last: number;
  /** 다시 움직인 것이 확인된 시각. null이면 마지막 기록까지 멈춰 있다 */
  end: number | null;
  hours: number;
  activeBefore: boolean;
}

/** 네 지표가 모두 그대로인 연속 구간 */
export function idleRuns(ds: Dataset): IdleRun[] {
  const runs: IdleRun[] = [];
  for (const [member, list] of ds.records) {
    let run: IdleRun | null = null, active = false;
    for (let i = 1; i < list.length; i++) {
      const diff = METRICS.map((m) => value(list[i], totalCol(m)) - value(list[i - 1], totalCol(m)));
      if (diff.every((d) => d === 0)) {
        if (!run) runs.push(run = { member, guild: '', start: list[i - 1].t, last: 0, end: null, hours: 0, activeBefore: active });
        run.last = list[i].t;
        run.guild = list[i].guild;
        run.hours = (run.last - run.start) / HOUR;
      } else {
        if (run) run.end = list[i].t;
        run = null;
        active ||= diff.some((d) => d > 0);
      }
    }
  }
  return runs;
}

/** 최신 파일까지 멈춰 있는 사람(오래된 순) */
export const currentIdle = (ds: Dataset, stopHours = 48): IdleRun[] => idleRuns(ds)
  .filter((r) => r.end === null && r.last === ds.end && r.hours >= stopHours)
  .sort((a, b) => b.hours - a.hours || compareText(a.member, b.member));

// ------------------------------------------------------------ 닉네임 변경 후보
export interface Candidate { oldName: string; newName: string; at: number; score: number; before: number[]; after: number[] }

/** 이탈한 사람과 직후 나타난 사람의 누적값이 이어지면 후보로 제안한다(자동으로 연결하지 않는다). */
export function renameCandidates(ds: Dataset, maxGap = 3): Candidate[] {
  const all = [...ds.records.values()];
  const totals = (r: Rec) => METRICS.map((m) => value(r, totalCol(m)));
  const left = all.map((l) => l[l.length - 1]).filter((r) => r.t < ds.end);
  const came = all.map((l) => l[0]).filter((r) => r.t > ds.start);
  const limits = new Map<string, number[]>();
  const limitOf = (a: number, b: number) => {
    const key = `${a}_${b}`;
    if (!limits.has(key)) {
      const top = METRICS.map(() => -Infinity);
      for (const list of all) {
        const x = list.find((r) => r.k === a), y = list.find((r) => r.k === b);
        if (x && y) METRICS.forEach((m, i) => { top[i] = Math.max(top[i], value(y, totalCol(m)) - value(x, totalCol(m))); });
      }
      limits.set(key, top.map((x) => (Number.isFinite(x) ? x * 1.5 : 0)));
    }
    return limits.get(key)!;
  };
  const result: Candidate[] = [];
  for (const old of left) {
    const before = totals(old);
    if (before.filter((x) => x > 0).length < 2) continue;
    for (const fresh of came) {
      if (fresh.k <= old.k || fresh.k > old.k + maxGap) continue;
      if (ds.resets.some(([a, b]) => a >= old.t && b <= fresh.t)) continue;
      const after = totals(fresh);
      if (after.some((x, i) => x < before[i])) continue;
      // 그 사이 다른 회원들이 번 최대치의 1.5배, 또는 누적의 0.5%까지만 자연스러운 증가로 본다.
      const limit = limitOf(old.k, fresh.k);
      if (after.some((x, i) => x - before[i] > Math.max(limit[i], before[i] * 0.005))) continue;
      const score = after.reduce((s, x, i) => s + (x - before[i]) / Math.max(before[i], 1), 0)
        + (old.guild !== fresh.guild ? 0.02 : 0) + (old.state !== fresh.state ? 0.02 : 0);
      result.push({ oldName: old.name, newName: fresh.name, at: fresh.t, score, before, after });
    }
  }
  return result.sort((a, b) => a.score - b.score);
}

// ------------------------------------------------------------ 작계
export interface Suggestion { start: number; end: number; minutes: number; rate: number; kind: Kind; name: string; suggestion: Kind }

function percentile(values: number[], p: number): number {
  const v = [...values].sort((a, b) => a - b), at = ((v.length - 1) * p) / 100, i = Math.floor(at);
  return v[i] + ((v[i + 1] ?? v[i]) - v[i]) * (at - i);
}

/**
 * 구간별 자동 추정. 저장하지 않으며, 사람이 지정해야 꼬리표가 된다.
 * 간격만으로는 작계와 대기를 구분할 수 없으므로 동맹 전체의 시간당 전공 수급량을 함께 본다.
 */
export function suggestTags(ds: Dataset, tags: Tag[], minMinutes = 30, maxMinutes = 120): Suggestion[] {
  const periods = intervalPeriods(ds.times);
  const r = computeRates(ds, '전공', periods);
  const rate = periods.map((_, j) => {
    let sum = 0, people = 0;
    for (let at = j; at < r.rate.length; at += r.cols) if (Number.isFinite(r.rate[at])) { sum += r.rate[at]; people++; }
    return people ? sum / people : NaN;
  });
  const known = rate.filter(Number.isFinite);
  const [low, high] = known.length >= 6 ? [percentile(known, 20), percentile(known, 90)] : [0, 0];
  // 활발한 구간과 조용한 구간의 차이가 두 배도 안 되면 구분할 근거가 없다.
  const cut = high > 0 && high >= 2 * low ? Math.sqrt(Math.max(low, high / 100) * high) : null;
  return periods.map((p, i) => {
    const tag = tagOf(tags, p.start, p.end), minutes = (p.end - p.start) / MIN, x = rate[i];
    let suggestion: Kind = '';
    if (cut !== null && Number.isFinite(x)) {
      if (x < cut) suggestion = 'between';
      else if (minutes >= minMinutes && minutes <= maxMinutes) suggestion = 'op';
    }
    return { start: p.start, end: p.end, minutes, rate: x, kind: tag?.kind ?? '', name: tag?.name ?? '', suggestion };
  });
}

export type Style = '비교할 구간 없음' | '작계 때 위주' | '작계 사이 위주' | '거의 활동 없음' | '고르게 활동';
export interface OpSummary { period: Period; people: number; joined: number; merit: number; contrib: number }
export interface OpPerson {
  member: string; guild: string; ops: number; joined: number; opShare: number; opMerit: number; opContrib: number;
  betweenShare: number; betweenMerit: number; betweenContrib: number; style: Style;
}

/** 확정된 작계의 참여 현황. 전공·공헌이 모두 0이면 미참여로 추정한다. */
export function participation(ds: Dataset, tags: Tag[], start: number, end: number): { ops: OpSummary[]; people: OpPerson[] } {
  const periods = intervalPeriods(ds.times, tags, true).filter((p) => p.start >= start && p.end <= end);
  const merit = computeRates(ds, '전공', periods), contrib = computeRates(ds, '공헌', periods);
  const cols = periods.length;
  const seen = (at: number) => Number.isFinite(merit.rate[at]) && Number.isFinite(contrib.rate[at]);
  const joined = (at: number) => seen(at) && (merit.gain[at] > 0 || contrib.gain[at] > 0);
  const ops = periods.flatMap((p, j): OpSummary[] => {
    if (p.kind !== 'op') return [];
    const s = { period: p, people: 0, joined: 0, merit: 0, contrib: 0 };
    for (let at = j; at < merit.gain.length; at += cols) {
      if (seen(at)) s.people++;
      if (joined(at)) s.joined++;
      s.merit += merit.gain[at] || 0;
      s.contrib += contrib.gain[at] || 0;
    }
    return [s];
  });
  const people = ds.members.flatMap((member, m): OpPerson[] => {
    const stat = (kind: Kind) => {
      const at = periods.flatMap((p, j) => (p.kind === kind ? [m * cols + j] : []));
      const total = at.filter(seen).length, came = at.filter(joined).length;
      const hourly = (r: Rates) => {
        const cov = at.reduce((s, i) => s + r.covered[i], 0);
        return cov > 0 ? at.reduce((s, i) => s + (r.gain[i] || 0), 0) / cov : NaN;
      };
      return { total, came, share: total ? (came / total) * 100 : NaN, merit: hourly(merit), contrib: hourly(contrib) };
    };
    if (!periods.some((_, j) => seen(m * cols + j))) return [];
    const a = stat('op'), b = stat('between');
    const style: Style = Number.isNaN(a.share) || Number.isNaN(b.share) ? '비교할 구간 없음'
      : a.share >= 50 && b.share <= a.share / 2 ? '작계 때 위주'
        : b.share >= 50 && a.share <= b.share / 2 ? '작계 사이 위주'
          : a.share < 20 && b.share < 20 ? '거의 활동 없음' : '고르게 활동';
    return [{
      member, guild: infoAt(ds, member, ds.end)!.guild, ops: a.total, joined: a.came, opShare: a.share, opMerit: a.merit, opContrib: a.contrib,
      betweenShare: b.share, betweenMerit: b.merit, betweenContrib: b.contrib, style,
    }];
  });
  return { ops, people };
}

/** [start, end]에 꼬리표를 단다. kind가 비어 있으면 지운다. 겹치는 기존 꼬리표는 겹친 만큼만 잘라낸다. */
export function applyTag(tags: Tag[], start: number, end: number, kind: Kind, name = ''): Tag[] {
  makePeriod(start, end);
  const kept = tags.flatMap((t) => (t.start < end && t.end > start
    ? [{ ...t, end: start }, { ...t, start: end }].filter((x) => x.start < x.end && x.start >= t.start && x.end <= t.end) : [t]));
  if (kind) kept.push({ start, end, kind, name: name.trim().slice(0, 40) });
  return kept.sort((a, b) => a.start - b.start);
}

// ------------------------------------------------------------ 주간 초기화 확인
export interface ResetCheck { start: number; end: number; matches: boolean }

/** '이번 주' 값이 여러 명에게서 함께 줄어든 구간과, 그 안에 설정된 초기화 시각이 들어 있는지 */
export function checkWeekReset(ds: Dataset, resetDay: number, hour: number): ResetCheck[] {
  // 시즌이 초기화되면 '이번 주' 값도 함께 0이 되므로, 그 구간으로는 주간 초기화 시각을 따지지 않는다.
  return commonDrops(ds.records, ds.times, 0).filter(([a, b]) => !ds.resets.some(([x, y]) => x === a && y === b)).map(([a, b]) => {
    let moment = dayStart(a) - ((weekday(a) - resetDay + 7) % 7) * DAY + hour * HOUR;
    while (moment <= a) moment += 7 * DAY;
    return { start: a, end: b, matches: moment <= b };
  });
}
