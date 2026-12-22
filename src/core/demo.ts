/** 체험 모드와 시험에 쓰는 합성(가짜) 자료. 실제 동맹 자료는 쓰지 않는다. */
import type { Snapshot } from './analysis';
import type { Sheet } from './parse';
import type { Mark } from './season';
import { ALL_COLUMNS, GUILD, NAME, NUMBERS, STATE, WIDTH } from './schema';
import { DAY, dayStart, HOUR, MIN, weekday } from './time';

const FIRST = ['새벽', '푸른', '붉은', '하얀', '검은', '고요한', '달리는', '춤추는', '졸린', '느긋한', '용감한', '수줍은', '배고픈', '커다란', '작은', '반짝', '구름', '별빛', '바람', '들꽃'];
const SECOND = ['호랑이', '고래', '여우', '두루미', '너구리', '수달', '토끼', '사슴', '부엉이', '거북이'];
const GUILDS = ['선발대', '일군단', '이군단', '삼군단'];
const MARKS = ['', '', '', '丶', 'ㆍ', '★'];

/** 심어 둔 사람. 시험이 이 사람들을 찾아내는지 확인한다. */
export const PLANTED = {
  surge: '폭풍성장', drop: '갑자기뜸함', stop: '휴가중', resume: '돌아온탕아', fresh: '새내기', left: '작별인사',
  oldName: '옛날이름', newName: '바뀐이름', moved: '이사왔어요', opOnly: '작계만참여', betweenOnly: '틈새채집',
};

function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo)), lognormal: (mu: number, s: number) => Math.exp(mu + s * normal()), normal };
}

export interface DemoOptions { days?: number; members?: number; seed?: number; end?: number; plant?: boolean; /** 총량이 0에서 시작한다(시즌의 처음) */ fresh?: boolean }
export interface Demo { snapshots: Snapshot[]; ops: [number, number][] }

/** 하루 두세 번의 작계 전후와, 그와 무관한 업로드를 섞은 불규칙한 시각의 자료 */
export function simulate({ days = 21, members = 200, seed = 7, end = Date.UTC(2026, 10, 30, 23, 0, 12), plant = true, fresh = false }: DemoOptions = {}): Demo {
  const rng = random(seed);
  const times = new Set([end]), ops: [number, number][] = [];
  for (let d = 0; d <= days; d++) {
    const day = dayStart(end) - (days - d) * DAY;
    for (const hour of [12, 19, 21.5]) {
      if (rng.next() < 0.12) continue;
      const a = day + hour * HOUR + rng.int(0, 20) * MIN + rng.int(0, 60) * 1000, b = a + rng.int(45, 90) * MIN;
      if (b >= end) continue;
      ops.push([a, b]);
      times.add(a).add(b);
      if (rng.next() < 0.2) times.add(Math.floor((a + b) / 2000) * 1000);
    }
    for (const hour of [0.7, 8, 10.5, 15.5, 17.5]) {
      const t = day + hour * HOUR + rng.int(0, 40) * MIN + rng.int(0, 60) * 1000;
      if (rng.next() < 0.8 && t < end) times.add(t);
    }
  }
  const planted = plant ? Object.values(PLANTED).filter((x) => x !== PLANTED.newName) : [];
  const names = Array.from({ length: Math.max(members - planted.length, 0) }, (_, i) => {
    const base = `${MARKS[i % MARKS.length]}${FIRST[i % 20]}${SECOND[Math.floor(i / 20) % 10]}`;
    return i < 200 ? base : `${base}${Math.floor(i / 200) + 1}`;
  }).concat(planted);
  const n = names.length, who = (name: string) => names.indexOf(name);
  const level = names.map(() => (rng.next() < 0.06 ? 0 : rng.lognormal(0, 0.6)));
  for (const p of planted) level[who(p)] = p === PLANTED.surge || p === PLANTED.drop ? 1.6 : 1;
  const opWeight = names.map(() => 0.6 + rng.next() * 0.8);
  const guild = names.map((_, i) => (i < 3 ? '없음' : GUILDS[i % 4]));
  const state = names.map(() => (rng.next() < 0.93 ? '가온주' : '다온주'));
  const totals = names.map(() => [rng.lognormal(19.2, 0.5), rng.lognormal(14.6, 0.6), rng.lognormal(11, 0.4), rng.lognormal(15.2, 0.6)].map((x) => (fresh ? 0 : Math.round(x))));
  const week = names.map(() => [0, 0, 0, 0]);
  const power = names.map(() => Math.round(Math.min(Math.max(37000 + rng.normal() * 6000, 3000), 50000)));
  const donor = names.map(() => rng.next() < 0.05);
  const ago = (d: number) => end - d * DAY;
  const sorted = [...times].sort((a, b) => a - b);
  const snapshots = sorted.map((now, k): Snapshot => {
    if (k) {
      const before = sorted[k - 1], span = (now - before) / HOUR, middle = (now + before) / 2;
      const inOp = Math.min(ops.reduce((s, [a, b]) => s + Math.max(Math.min(now, b) - Math.max(before, a), 0), 0) / HOUR, span);
      const hour = (middle % DAY) / HOUR, calm = hour >= 1 && hour < 8 ? 0.12 : 0.5; // 새벽에는 활동이 적다
      const monday = dayStart(now) - weekday(now) * DAY;
      for (let i = 0; i < n; i++) {
        const name = names[i];
        let mult = 1, op = 1, rest = 1;
        if (plant) {
          if (name === PLANTED.surge && middle > ago(1)) mult = 5;
          if (name === PLANTED.drop && middle > ago(1)) mult = 0.03;
          if (name === PLANTED.stop && middle > ago(3.6)) mult = 0;
          if (name === PLANTED.resume && middle > ago(11) && middle < ago(5)) mult = 0;
          if (name === PLANTED.opOnly) rest = 0;
          if (name === PLANTED.betweenOnly) { op = 0; rest = 3; }
        }
        const work = level[i] * mult * (inOp * 4 * opWeight[i] * op + (span - inOp) * calm * rest);
        const gain = [45000, 900, 9].map((x) => Math.round(work * x * rng.lognormal(0, 0.35)));
        gain.push(donor[i] && work > 0 && rng.next() < 0.1 ? 50000 : 0);
        if (before < monday && monday <= now) week[i] = [0, 0, 0, 0];
        for (let c = 0; c < 4; c++) { week[i][c] += gain[c]; totals[i][c] += gain[c]; }
        if (work > 0) power[i] += rng.int(0, 4);
      }
    }
    const sheet: Sheet = { names: [], guilds: [], states: [], values: new Float64Array(0) }, values: number[] = [];
    for (let i = 0; i < n; i++) {
      let name = names[i], g = guild[i];
      if (plant) {
        if ((name === PLANTED.fresh && now < ago(2.5)) || (name === PLANTED.left && now > ago(1.5))) continue;
        if (name === PLANTED.oldName && now > ago(5)) name = PLANTED.newName;
        if (name === PLANTED.moved) g = now > ago(2) ? '선발대' : '삼군단';
      }
      sheet.names.push(name);
      sheet.guilds.push(g);
      sheet.states.push(state[i]);
      values.push(...week[i], ...totals[i], power[i]);
    }
    sheet.values = Float64Array.from(values);
    return { t: now, sheet };
  });
  return { snapshots, ops };
}

/** 체험용: 마감한 지난 시즌 하나와 진행 중인 새 시즌. 사람 몇 명은 한쪽에만 있다. */
export function simulateSeasons(end: number, members = 200): { snapshots: Snapshot[]; marks: Mark[] } {
  const now = simulate({ end, members, fresh: true }).snapshots;
  const old = simulate({ end: now[0].t - 9 * HOUR, members, days: 30, seed: 11, plant: false, fresh: true }).snapshots;
  return { snapshots: [...old, ...now], marks: [{ end: old.at(-1)!.t, name: '시즌 1' }] };
}

/** 게임에서 받는 것과 같은 모양의 CSV 글자 */
export function demoCsv(sheet: Sheet): string {
  const rows = sheet.names.map((name, r) => ALL_COLUMNS.map((c) => {
    if (c === NAME) return name;
    if (c === GUILD) return sheet.guilds[r];
    if (c === STATE) return sheet.states[r];
    const i = NUMBERS.indexOf(c);
    return i >= 0 ? sheet.values[r * WIDTH + i] : c.includes('랭킹') ? r + 1 : 5;
  }).join(', '));
  return `\ufeff${[ALL_COLUMNS.join(', '), ...rows].join('\n')}\n`;
}
