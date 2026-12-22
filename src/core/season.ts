/**
 * 시즌 나누기. 저장하는 것은 '시즌마다 마지막 파일의 시각과 이름'뿐이고, 올린 파일은 건드리지 않는다.
 * 파일은 자료 시각만으로 시즌이 정해지므로, 지난 시즌 파일을 늦게 올려도 지난 시즌에 들어간다.
 */
import { buildDataset, computeRates, type Dataset, type Link, makePeriod, median, type Snapshot } from './analysis';
import { compareText, type Sheet } from './parse';
import { type Metric, totalCol, WIDTH } from './schema';
import { DAY, HOUR } from './time';

/** 마감한 시즌. end: 그 시즌의 마지막 파일 시각(이 시각까지 포함). 시즌을 가리키는 이름표로도 쓴다. */
export interface Mark { end: number; name: string }
/** after < 자료 시각 <= until 인 파일이 이 시즌이다. */
export interface Season { name: string; after: number; until: number; archived: boolean }

export const NAME_MAX = 30;
export const CURRENT = '현재 시즌';
export const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

/** 오래된 순서. 맨 뒤는 늘 현재 시즌이다. 한 번도 나누지 않았으면 모든 자료가 현재 시즌이다. */
export function seasonsOf(marks: Mark[]): Season[] {
  const list = marks.map((m, i): Season => ({ name: m.name, after: marks[i - 1]?.end ?? -Infinity, until: m.end, archived: true }));
  return [...list, { name: CURRENT, after: marks.at(-1)?.end ?? -Infinity, until: Infinity, archived: false }];
}
export const inSeason = (s: Season, t: number) => t > s.after && t <= s.until;
export const seasonAt = (marks: Mark[], t: number): Season => seasonsOf(marks).find((s) => inSeason(s, t))!;
export const isArchived = (marks: Mark[], t: number) => marks.some((m) => t <= m.end);

/** 아직 쓰지 않은 '시즌 N' */
export function nextName(marks: Mark[]): string {
  for (let n = marks.length + 1; ; n++) if (!marks.some((m) => m.name === `시즌 ${n}`)) return `시즌 ${n}`;
}

// ------------------------------------------------------------ 바꾸기. 그사이 다른 사람이 바꿔서 할 수 없으면 null
/** after: 이 사람이 화면에서 본 현재 시즌의 시작. 달라졌으면 다른 사람이 먼저 마감한 것이다. */
export function closeSeason(marks: Mark[], after: number, end: number, name: string): Mark[] | null {
  if ((marks.at(-1)?.end ?? -Infinity) !== after || !(end > after)) return null;
  return [...marks, { end, name: cleanName(name) || nextName(marks) }];
}
/** 마감 취소. 가장 최근 것만 되돌린다. 그 자료는 현재 시즌과 다시 합쳐진다. */
export const reopenSeason = (marks: Mark[], end: number): Mark[] | null => (marks.at(-1)?.end === end ? marks.slice(0, -1) : null);
export const renameSeason = (marks: Mark[], end: number, name: string): Mark[] | null =>
  (cleanName(name) && marks.some((m) => m.end === end) ? marks.map((m) => (m.end === end ? { ...m, name: cleanName(name) } : m)) : null);
/** 가장 최근에 마감한 시즌의 끝을 뒤로 옮긴다. */
export const extendSeason = (marks: Mark[], end: number, to: number): Mark[] | null =>
  (marks.at(-1)?.end === end && to > end ? [...marks.slice(0, -1), { ...marks.at(-1)!, end: to }] : null);

/** 백업의 시즌을 더한다. 이 방에 이미 있는 구분은 바꾸지 않고, 그보다 뒤의 것만 붙인다. */
export function mergeMarks(now: Mark[], saved: Mark[]): Mark[] {
  const last = now.at(-1)?.end ?? -Infinity;
  return [...now, ...saved.filter((m) => m.end > last && !now.some((x) => x.name === m.name))];
}

// ------------------------------------------------------------ 새 시즌 알아채기
const MAIN: Metric[] = ['공헌', '전공'];
const MIN_SHARED = 5;
const MIN_OVERLAP = 0.3; // 두 파일에 겹치는 사람이 작은 쪽 명단의 30%는 되어야 판단한다
const MOST = 0.8; // 겹치는 사람 가운데 이만큼이 같은 모습이어야 한다

/**
 * 두 파일에 모두 있는 사람의 공헌·전공 총량이 어떻게 되었나.
 * 주마다 초기화되는 '이번 주' 값은 보지 않는다. 겹치는 사람이 적으면 판단하지 않는다.
 */
export function compareSheets(a: Sheet, b: Sheet): 'reset' | 'goes-on' | 'unclear' {
  const row = new Map(b.names.map((n, i) => [n, i]));
  let shared = 0, judged = 0, fell = 0, kept = 0;
  a.names.forEach((name, i) => {
    const j = row.get(name);
    if (j === undefined) return;
    shared++;
    const pairs = MAIN.map((m) => [a.values[i * WIDTH + totalCol(m)], b.values[j * WIDTH + totalCol(m)]]).filter(([x]) => x > 0);
    if (!pairs.length) return;
    judged++;
    if (pairs.every(([x, y]) => y < x / 2)) fell++;
    if (pairs.every(([x, y]) => y >= x)) kept++;
  });
  if (judged < MIN_SHARED || shared < MIN_OVERLAP * Math.min(a.names.length, b.names.length)) return 'unclear';
  return fell >= MOST * judged ? 'reset' : kept >= MOST * judged ? 'goes-on' : 'unclear';
}

export interface ResetFound { /** 지난 시즌의 마지막 파일 */ before: number; /** 새 시즌의 첫 파일 */ after: number }

/** 가장 먼저 일어난 시즌 초기화. 파일 하나만 잘못되어 바로 다음 파일에서 되돌아온 것은 치지 않는다. */
export function findReset(snaps: Snapshot[]): ResetFound | null {
  for (let i = 1; i < snaps.length; i++) {
    const a = snaps[i - 1], b = snaps[i], next = snaps[i + 1];
    if (compareSheets(a.sheet, b.sheet) !== 'reset') continue;
    if (next && compareSheets(a.sheet, next.sheet) !== 'reset') continue;
    // 바로 앞 파일이 잘못 부풀려진 것이라면 그 앞 파일과는 이어진다.
    if (i >= 2 && compareSheets(snaps[i - 2].sheet, b.sheet) === 'goes-on') continue;
    return { before: a.t, after: b.t };
  }
  return null;
}

/**
 * 마감한 뒤에 올라왔지만 지난 시즌에 그대로 이어지는 파일들의 마지막 시각.
 * 시즌의 정말 마지막 파일을 늦게 올렸거나 너무 일찍 마감한 경우다.
 */
export function findLeftover(lastArchived: Snapshot | undefined, current: Snapshot[]): { to: number; count: number } | null {
  if (!lastArchived || !current.length || compareSheets(lastArchived.sheet, current[0].sheet) !== 'goes-on') return null;
  const reset = findReset(current), rest = reset ? current.filter((s) => s.t <= reset.before) : current;
  return { to: rest.at(-1)!.t, count: rest.length };
}

// ------------------------------------------------------------ 시즌끼리 비교
export interface Side {
  /** 첫 파일부터 비교한 끝까지의 날수 */
  days: number;
  /** 첫 파일 이전에 이미 쌓여 있던 양이 며칠치인가(어림). 알 수 없으면 NaN */
  late: number;
}
export interface Half {
  /** 비교 기간에 번 양. 이 기간의 기록이 모자라면 NaN */
  gain: number;
  /** 기록이 있는 시간의 하루 평균 */
  daily: number;
  /** 마지막 파일에 적힌 총량 */
  total: number;
  /** 비교 기간의 80%보다 짧게만 기록이 있다 */
  short: boolean;
}
export interface Pair { member: string; guild: string; where: 'both' | 'new' | 'gone'; old?: Half; now?: Half; diff: number; pct: number }
export interface SeasonCompare { old: Side; now: Side; pairs: Pair[] }

/** 비교할 때는 시즌 사이에 이어 둔 이름까지 모두 쓴다. */
export const compareSet = (snaps: Snapshot[], links: Link[]) => buildDataset(snaps, links);
export const observedDays = (ds: Dataset) => (ds.end - ds.start) / DAY;

function halves(ds: Dataset, metric: Metric, days: number): { side: Side; people: Map<string, Half> } {
  const end = Math.min(ds.end, ds.start + days * DAY), people = new Map<string, Half>();
  const r = end > ds.start ? computeRates(ds, metric, [makePeriod(ds.start, end)]) : null, hours = (end - ds.start) / HOUR;
  const already: number[] = [];
  ds.members.forEach((m, i) => {
    const list = ds.records.get(m)!, last = list[list.length - 1], first = list[0], at = (x: typeof last) => x.sheet.values[x.row * WIDTH + totalCol(metric)];
    const daily = r ? r.rate[i] * 24 : NaN;
    people.set(m, { gain: r ? r.gain[i] : NaN, daily, total: at(last), short: !r || r.covered[i] < 0.8 * hours });
    if (first.t === ds.start && daily > 0) already.push(at(first) / daily);
  });
  return { side: { days: (end - ds.start) / DAY, late: median(already) }, people };
}

/** old가 앞선 시즌. days를 주면 두 시즌 모두 첫 파일부터 그 날수까지만 본다. */
export function compareSeasons(old: Dataset, now: Dataset, metric: Metric, days = Infinity): SeasonCompare {
  const a = halves(old, metric, days), b = halves(now, metric, days);
  const names = [...new Set([...a.people.keys(), ...b.people.keys()])].sort(compareText);
  const pairs = names.map((member): Pair => {
    const x = a.people.get(member), y = b.people.get(member);
    const diff = x && y ? y.daily - x.daily : NaN;
    return {
      member, guild: (now.records.get(member) ?? old.records.get(member))!.at(-1)!.guild, where: x && y ? 'both' : y ? 'new' : 'gone', old: x, now: y,
      diff, pct: x && x.daily > 0 ? (diff / x.daily) * 100 : NaN,
    };
  });
  return { old: a.side, now: b.side, pairs };
}
