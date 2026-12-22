/** 계산이 지켜야 하는 약속들. 첫 버전(Python)의 시험을 옮긴 것이다. */
import { describe, expect, test } from 'vitest';
import * as an from '../../src/core/analysis';
import { PLANTED, simulate } from '../../src/core/demo';
import * as ev from '../../src/core/events';
import { METRICS, type Metric, totalCol } from '../../src/core/schema';
import { DAY, HOUR, weekday } from '../../src/core/time';
import { crowd, every, H, type People, random, range, snaps, table } from './helpers';

const demo = simulate(), ds0 = an.buildDataset(demo.snapshots)!;
const sum = (v: ArrayLike<number>) => Array.from(v).reduce((s, x) => s + (Number.isNaN(x) ? 0 : x), 0);
const rowOf = (r: an.Rates, i: number) => [...r.gain.slice(i * r.cols, (i + 1) * r.cols)];
function judgeLast(ds: an.Dataset, { tags = [] as an.Tag[], metric = '전공' as Metric, target = -1, params = an.DEFAULT_PARAMS } = {}) {
  const grid = an.intervalPeriods(ds.times, tags);
  const j = an.judge(ds, grid, an.computeRates(ds, metric, grid), target < 0 ? grid.length - 1 : target, params);
  return { ...j, of: (m: string) => j.rows.find((r) => r.member === m)! };
}

describe('번 양', () => {
  test('경계에 파일이 없으면 추정으로 표시하고, 자료 밖은 비운다', () => {
    const ds = table([H(0), H(4), H(10)], { 가: [0, 40, 100] });
    const r = an.computeRates(ds, '공헌', [[0, 4], [2, 7], [8, 20], [10, 12], [-5, 0]].map(([a, b]) => an.makePeriod(H(a), H(b))));
    expect([...r.gain]).toEqual([40, 50, 20, NaN, NaN].map((x) => (Number.isNaN(x) ? NaN : expect.closeTo(x, 6))));
    expect([...r.estimated].slice(0, 2)).toEqual([0, 1]);
    expect(r.covered[2]).toBeCloseTo(2);
    expect(r.rate[2]).toBeCloseTo(10);
  });
  test('모든 구간이 있고, 더하면 전체 차이와 같다', () => {
    const grid = an.intervalPeriods(ds0.times);
    expect(grid).toHaveLength(ds0.times.length - 1);
    expect(Math.max(...grid.map(an.fullHours))).toBeGreaterThan(5);
    for (const metric of METRICS) {
      const r = an.computeRates(ds0, metric, grid);
      ds0.members.forEach((m, i) => {
        const list = ds0.records.get(m)!;
        expect(Math.abs(sum(rowOf(r, i)) - (an.value(list.at(-1)!, totalCol(metric)) - an.value(list[0], totalCol(metric))))).toBeLessThan(1);
      });
    }
  });
  test('올린 순서는 결과에 영향이 없다', () => {
    const list = snaps(every(2, 8), { 가: range(0, 80, 10), 나: range(0, 8) });
    const mixed = [3, 0, 7, 1, 6, 2, 5, 4].map((i) => list[i]);
    const [a, b] = [list, mixed].map((l) => an.buildDataset(l)!);
    expect(b.times).toEqual(a.times);
    expect(an.computeRates(b, '공헌', an.intervalPeriods(b.times)).gain).toEqual(an.computeRates(a, '공헌', an.intervalPeriods(a.times)).gain);
  });
  test('이번 주 값의 초기화는 번 양에 영향이 없고, 설정이 어긋나면 알 수 있다', () => {
    const ok = ev.checkWeekReset(ds0, 0, 0);
    expect(ok.length).toBeGreaterThanOrEqual(2);
    expect(ok.every((c) => c.matches)).toBe(true);
    expect(ev.checkWeekReset(ds0, 2, 5).some((c) => c.matches)).toBe(false);
    expect(an.computeRates(ds0, '공헌', an.intervalPeriods(ds0.times)).gain.some((x) => x < 0)).toBe(false);
  });
});

describe('총량이 줄어든 경우', () => {
  test('줄어든 구간은 빼고, 급감으로 보지 않는다', () => {
    const people: People = Object.fromEntries(range(0, 10).map((i) => [`보통${i}`, range(100, 900, 100)]));
    people.이상 = [100, 200, 300, 400, 500, 50, 80, 110];
    const ds = table(every(2, 8), people);
    const gain = rowOf(an.computeRates(ds, '공헌', an.intervalPeriods(ds.times)), ds.members.indexOf('이상'));
    expect(gain[4]).toBeNaN();
    expect(gain[5]).toBe(30);
    expect(sum(gain)).toBe(460);
    expect(new Set(ev.findEvents(ds).filter((e) => e.member === '이상').map((e) => e.type))).toEqual(new Set(['누적값 감소']));
    expect(ds.resets).toEqual([]);
    expect(judgeLast(ds, { metric: '공헌', target: 4 }).of('이상')?.verdict ?? 'lack').toBe('lack');
  });
  test('잘못된 파일 하나가 가짜 급증을 만들지 않는다', () => {
    const ds = table(every(2, 6), { 골: [100, 110, 5, 130, 140, 150], 봉: [100, 110, 9999, 130, 140, 150] });
    const r = an.computeRates(ds, '공헌', an.intervalPeriods(ds.times));
    for (const k of [0, 1]) {
      expect(rowOf(r, k).slice(1, 3)).toEqual([NaN, NaN]);
      expect(sum(rowOf(r, k))).toBe(30);
    }
  });
  test('시즌 초기화는 한 번만 알린다', () => {
    const people: People = Object.fromEntries(range(0, 10).map((i) => [`회원${i}`, [1000, 1100, 0, 90 + i]]));
    people.작은이 = [0, 0, 0, 5];
    const ds = table(every(2, 4), people), types = ev.findEvents(ds).map((e) => e.type);
    expect(ds.resets).toEqual([[H(2), H(4)]]);
    expect(types.filter((t) => t === '시즌 초기화 의심')).toHaveLength(1);
    expect(types).not.toContain('누적값 감소');
    const r = an.computeRates(ds, '전공', an.intervalPeriods(ds.times));
    ds.members.forEach((_, i) => expect(rowOf(r, i)[1]).toBeNaN());
  });
});

describe('기간 나누기', () => {
  test.each([3, 4])('%i일씩', (days) => {
    const ds = table(every(12, 25), { 가: range(0, 250, 10) });
    const shown = an.clipPeriods(an.gridPeriods(ds.start, ds.end, 'day', days, H(0), ds.end), H(0), ds.end).map(([, p]) => p);
    expect(shown.map(an.fullHours)).toEqual(Array(12 / days).fill(days * 24));
    for (const x of an.computeRates(ds, '공헌', shown).gain) expect(x).toBeCloseTo(20 * days);
    expect(shown.some((p) => an.isPartial(ds, p))).toBe(false);
  });
  test('자유 기간은 양끝이 잘리고, 잘린 칸은 덜 찬 것으로 표시한다', () => {
    const ds = table(every(6, 41), { 가: range(0, 410, 10) }), start = H(5), end = H(24 * 7 + 13);
    const shown = an.clipPeriods(an.gridPeriods(ds.start, ds.end, 'day', 3, start, end), start, end).map(([, p]) => p);
    expect(shown.map((p) => an.isPartial(ds, p))).toEqual([true, false, true]);
    expect([shown[0].start, shown.at(-1)!.end]).toEqual([start, end]);
    expect(sum(an.computeRates(ds, '공헌', shown).gain)).toBeCloseTo(((end - start) / HOUR / 6) * 10);
    const [first] = an.clipPeriods(an.gridPeriods(ds.start, ds.end, 'day', 3, start, end, { align: 'range' }), start, end)[0].slice(1) as [an.Period];
    expect(first.start).toBe(start);
    expect(an.isPartial(ds, first)).toBe(false);
  });
  test('덜 찬 기간은 절대 급감이 아니다', () => {
    const people: People = Object.fromEntries(range(0, 12).map((i) => [`회원${i}`, [...range(0, 6000, 100), 5900, 5900]]));
    const ds = table(every(4, 62), people), grid = an.gridPeriods(ds.start, ds.end, 'day', 1, ds.start, ds.end), last = grid.length - 1;
    const j = an.judge(ds, grid, an.computeRates(ds, '공헌', grid), last, an.DEFAULT_PARAMS);
    expect(an.isPartial(ds, grid[last])).toBe(true);
    expect(new Set(j.rows.map((r) => r.verdict))).toEqual(new Set(['partial']));
  });
  test('주와 달의 경계', () => {
    const start = Date.UTC(2026, 0, 10), end = Date.UTC(2026, 2, 20);
    const weeks = an.gridPeriods(start, end, 'week', 1, start, end, { weekReset: [0, 5] });
    expect(weeks.every((p) => weekday(p.start) === 0 && new Date(p.start).getUTCHours() === 5)).toBe(true);
    expect(weeks[0].start).toBeLessThanOrEqual(start);
    const months = an.gridPeriods(start, end, 'month', 1, start, end);
    expect(months.map((p) => new Date(p.start).getUTCMonth()).slice(0, 3)).toEqual([0, 1, 2]);
    expect(an.fullHours(months[1])).toBe(28 * 24);
    expect(() => an.gridPeriods(start - 9000 * DAY, end, 'hour', 1, start, end)).toThrow('너무 잘게');
  });
  test('파일 간격보다 잘게 나누면 믿지 않는다', () => {
    const ds = crowd(Array(20).fill(100), { hours: 12 }), grid = an.gridPeriods(ds.start, ds.end, 'hour', 3, ds.start, ds.end);
    const j = an.judge(ds, grid, an.computeRates(ds, '공헌', grid), 60, an.DEFAULT_PARAMS);
    expect(j.rows.every((r) => r.coarse && r.verdict === 'lack')).toBe(true);
    expect([3, 12].map((h) => an.coarseShare(ds.times, ds.start, ds.end, h))).toEqual([1, 0]);
  });
});

describe('급증과 급감', () => {
  test('심어 둔 사람을 찾고, 평범한 사람은 거의 잘못 잡지 않는다', () => {
    const grid = an.gridPeriods(ds0.start, ds0.end, 'day', 1, ds0.start, ds0.end, { align: 'range' }), special = new Set<string>(Object.values(PLANTED));
    for (const metric of ['전공', '공헌'] as Metric[]) {
      const rates = an.computeRates(ds0, metric, grid), facts = an.gridFacts(ds0, grid);
      const back = an.gridPeriods(ds0.start, ds0.end, 'day', 1, ds0.end - 7 * DAY, ds0.end, { align: 'range' }), full = back.findIndex((p) => p.end === ds0.end);
      const j = an.judge(ds0, back, an.computeRates(ds0, metric, back), full, an.DEFAULT_PARAMS);
      const of = (m: string) => j.rows.find((r) => r.member === m)!.verdict;
      expect([of(PLANTED.surge), of(PLANTED.drop), of(PLANTED.stop)]).toEqual(['surge', 'drop', 'drop']);
      let wrong = 0, judged = 0;
      for (let i = 0; i < grid.length; i++) {
        for (const r of an.judge(ds0, grid, rates, i, an.DEFAULT_PARAMS, undefined, undefined, facts).rows) {
          if (special.has(r.member)) continue;
          if (r.verdict === 'surge' || r.verdict === 'drop') wrong++;
          if (r.verdict !== 'lack' && r.verdict !== 'partial') judged++;
        }
      }
      expect(judged).toBeGreaterThan(2000);
      expect(wrong / judged).toBeLessThan(0.004);
    }
  });
  test('다 같이 오른 큰 전쟁은 급증이 아니다', () => {
    const ds = crowd([100, 110, 95, 105, 100, 98, 400], { extra: { 혼자폭증: [...Array(6).fill(100), 4000], 그대로: Array(7).fill(100) } });
    const j = judgeLast(ds), normal = j.rows.filter((r) => r.member.startsWith('보통')).map((r) => r.verdict);
    expect(j.allyChange).toBeGreaterThan(200);
    expect(j.of('혼자폭증').verdict).toBe('surge');
    expect(normal).not.toContain('surge');
    expect(normal.filter((v) => v === 'allUp').length).toBeGreaterThan(15);
    expect(j.of('그대로').verdict).toBe('relDown');
  });
  test('아주 작은 숫자와, 늘 똑같던 사람', () => {
    const six = (x: number, last: number) => [...Array(6).fill(x), last];
    const j = judgeLast(crowd(Array(7).fill(100), { extra: { 작은: six(1, 6), 일정폭증: six(100, 500), 일정미세: six(100, 112), 늘영: six(0, 0), 영에서: six(0, 300) } }));
    expect(['작은', '일정폭증', '일정미세', '늘영', '영에서'].map((m) => j.of(m).verdict)).toEqual(['normal', 'surge', 'normal', 'normal', 'surge']);
    expect(Number.isFinite(j.of('일정폭증').zSelf)).toBe(true);
    expect(j.of('일정폭증').usual).toBe(100);
  });
  test('자료가 모자라면 판정은 미루고 변화는 보여준다', () => {
    const j = judgeLast(crowd([100, 100, 900]));
    expect(j.rows.every((r) => r.verdict === 'lack' && r.note === 'history' && Number.isFinite(r.rate) && Number.isFinite(r.change))).toBe(true);
    expect(judgeLast(crowd(Array(8).fill(100), { count: 3 })).rows.every((r) => r.verdict === 'lack' && r.note === 'peers')).toBe(true);
  });
  test('민감도가 높을수록 더 많이 잡는다', () => {
    const rng = random(5), rates = Object.fromEntries(range(0, 30).map((i) => [`들쭉${i}`, range(0, 10).map(() => 100 * rng.noise(0.5))]));
    const ds = crowd(Array(10).fill(100), { extra: rates });
    const count = (z: number, minChangePct: number) => judgeLast(ds, { params: { ...an.DEFAULT_PARAMS, z, minChangePct } }).rows.filter((r) => /surge|drop/.test(r.verdict)).length;
    expect(count(1.5, 15)).toBeGreaterThan(count(3.5, 30));
    expect(count(3.5, 30)).toBeGreaterThanOrEqual(count(4.5, 50));
  });
});

const wave = (n = 16) => range(0, n).map((i) => (i % 2 ? 50 : 400));
const tagAll = (ds: an.Dataset): an.Tag[] => ds.times.slice(1).map((end, i) => ({ start: ds.times[i], end, kind: i % 2 ? 'between' : 'op', name: '' }));

describe('작계', () => {
  test('표시해 두면 같은 종류끼리 견준다', () => {
    const ds = crowd(wave(), { hours: 1.5 });
    expect(judgeLast(ds).basis.kind).toBe('');
    const tagged = judgeLast(ds, { tags: tagAll(ds) });
    expect([tagged.basis.kind, tagged.basis.kindShort]).toEqual(['between', false]);
    expect(an.median(tagged.rows.map((r) => r.usual))).toBeGreaterThan(42);
    expect(an.median(tagged.rows.map((r) => r.usual))).toBeLessThan(58);
    expect(judgeLast(ds, { tags: tagAll(ds).slice(-2) }).basis.kindShort).toBe(true);
  });
  test('추천은 길이만 보지 않고, 저절로 적용되지 않는다', () => {
    const s = ev.suggestTags(crowd(wave(), { hours: 1.5 }), []);
    expect(s.map((x) => x.suggestion)).toEqual(range(0, 16).map((i) => (i % 2 ? 'between' : 'op')));
    expect(s.every((x) => x.kind === '')).toBe(true);
    expect(ev.suggestTags(crowd(Array(12).fill(100), { hours: 1.5 }), []).every((x) => x.suggestion === '')).toBe(true);
    expect(ev.suggestTags(crowd(wave(), { hours: 9 }), []).some((x) => x.suggestion === 'op')).toBe(false);
  });
  test('가상 자료의 작계를 맞힌다', () => {
    const s = ev.suggestTags(ds0, []).filter((x) => x.suggestion === 'op');
    expect(s.length).toBeGreaterThan(30);
    expect(s.filter((x) => demo.ops.some(([a, b]) => a <= x.start && x.end <= b)).length / s.length).toBeGreaterThan(0.95);
  });
  test('여러 칸을 한 작계로 묶고 참여자를 센다', () => {
    const ds = crowd([100, 400, 400, 50, 400], { hours: 1, extra: { 불참: [100, 0, 0, 50, 0], 일부참여: [0, 0, 9, 0, 0] } });
    const tags: an.Tag[] = [{ start: H(1), end: H(3), kind: 'op', name: '공성' }, { start: H(4), end: H(5), kind: 'op', name: '' }];
    const merged = an.intervalPeriods(ds.times, tags, true), split = an.intervalPeriods(ds.times, tags);
    expect(merged.map(an.fullHours)).toEqual([1, 2, 1, 1]);
    expect(split).toHaveLength(5);
    expect(merged[1].name).toBe('공성');
    const total = (g: an.Period[]) => ds.members.map((_, i) => sum(rowOf(an.computeRates(ds, '전공', g), i)));
    total(split).forEach((x, i) => expect(x).toBeCloseTo(total(merged)[i]));
    const { ops, people } = ev.participation(ds, tags, ds.start, ds.end), of = (m: string) => people.find((p) => p.member === m)!;
    expect(ops.map((o) => o.joined)).toEqual([21, 20]);
    expect([of('불참').opShare, of('일부참여').opShare]).toEqual([0, 50]);
  });
  test('활동 모습', () => {
    const tags = ev.suggestTags(ds0, []).flatMap((s): an.Tag[] => (s.suggestion ? [{ start: s.start, end: s.end, kind: s.suggestion, name: '' }] : []));
    const { people } = ev.participation(ds0, tags, ds0.start, ds0.end), of = (m: string) => people.find((p) => p.member === m)!.style;
    expect([of(PLANTED.opOnly), of(PLANTED.betweenOnly)]).toEqual(['작계 때 위주', '작계 사이 위주']);
  });
  test('겹치게 표시하면 앞의 것은 겹친 만큼만 잘린다', () => {
    let tags = ev.applyTag([], H(0), H(6), 'op', ' 첫째 ');
    tags = ev.applyTag(tags, H(2), H(4), 'between');
    expect(tags.map((t) => [(t.start - H(0)) / HOUR, (t.end - H(0)) / HOUR, t.kind, t.name])).toEqual([[0, 2, 'op', '첫째'], [2, 4, 'between', ''], [4, 6, 'op', '첫째']]);
    expect(ev.applyTag(tags, H(0), H(6), '')).toEqual([]);
    expect(() => ev.applyTag([], H(1), H(1), 'op')).toThrow();
  });
});

describe('새 소식과 이름', () => {
  test('심어 둔 일을 찾는다', () => {
    const events = ev.findEvents(ds0), has = (m: string, type: ev.EventType) => events.some((e) => e.member === m && e.type === type);
    expect([has(PLANTED.stop, '활동 중단'), has(PLANTED.resume, '활동 재개'), has(PLANTED.fresh, '신규'), has(PLANTED.left, '이탈'), has(PLANTED.moved, '문벌 변경')]).toEqual(Array(5).fill(true));
    const idle = ev.currentIdle(ds0).map((r) => r.member);
    expect(idle).toContain(PLANTED.stop);
    expect(idle).not.toContain(PLANTED.resume);
  });
  test('세력치 급변, 이탈과 복귀', () => {
    const ds = an.buildDataset(snaps(every(2, 4), { 가: [1, 2, 3, 4], 나: [1, null, 3, 4] }, (n, i) => (n === '가' && i >= 2 ? 20000 : 30000)))!;
    expect(new Set(ev.findEvents(ds).map((e) => `${e.member} ${e.type}`))).toEqual(new Set(['가 세력치 급변', '나 이탈', '나 복귀']));
  });
  test('이름 바뀜은 추천만 하고, 이어 주면 한 사람이 된다', () => {
    const c = ev.renameCandidates(ds0);
    expect(c.map((x) => [x.oldName, x.newName])).toEqual([[PLANTED.oldName, PLANTED.newName]]);
    expect(ds0.members).toEqual(expect.arrayContaining([PLANTED.oldName, PLANTED.newName]));
    const linked = an.buildDataset(demo.snapshots, c.map(({ oldName, newName, at }) => ({ oldName, newName, at })))!;
    expect(linked.members).not.toContain(PLANTED.oldName);
    expect(linked.linkConflicts).toEqual([]);
    expect(linked.records.get(PLANTED.newName)).toHaveLength(linked.times.length);
    expect(ev.findEvents(linked).some((e) => e.member === PLANTED.newName && e.type === '신규')).toBe(false);
    expect(ev.renameCandidates(linked)).toEqual([]);
  });
  test('이름을 바꿨다가 되돌린 경우와, 함께 있는 두 이름', () => {
    const link = (oldName: string, newName: string, h: number) => ({ oldName, newName, at: H(h) });
    expect(table(every(2, 3), { A: [1, null, 3], B: [null, 2, null] }, [link('A', 'B', 2), link('B', 'A', 4)]).members).toEqual(['A']);
    const both = table(every(2, 3), { A: [1, 2, 3], B: [null, 2, 3] }, [link('A', 'B', 3)]);
    expect(both.members).toEqual(['A', 'B']);
    expect(both.linkConflicts).toHaveLength(1);
  });
});

test('시간대별 모습은 파일이 촘촘한 만큼만 믿는다', () => {
  const ds = crowd(Array(48).fill(100)), p = an.hourProfile(ds, '전공', ds.start, ds.end, 6);
  expect(p).toHaveLength(4);
  expect(p.every((s) => s.trusted === 1 && s.rate > 85 && s.rate < 115)).toBe(true);
  expect(an.hourProfile(ds, '전공', ds.start, ds.end, 1).every((s) => s.trusted === 0)).toBe(true);
});
test('가상 자료는 늘 똑같이 만들어진다', () => {
  expect(simulate({ days: 2, members: 20 })).toEqual(simulate({ days: 2, members: 20 }));
});
