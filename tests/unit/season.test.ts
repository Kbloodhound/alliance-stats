/** 시즌 나누기, 새 시즌 알아채기, 시즌끼리 비교 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, test } from 'vitest';
import { buildDataset } from '../../src/core/analysis';
import { PLANTED, simulate, simulateSeasons } from '../../src/core/demo';
import { checkWeekReset, findEvents, renameCandidates } from '../../src/core/events';
import { parseCsv } from '../../src/core/parse';
import {
  closeSeason, compareSeasons, compareSheets, extendSeason, findLeftover, findReset, inSeason, mergeMarks, nextName, renameSeason, reopenSeason, seasonAt, seasonsOf,
} from '../../src/core/season';
import { WIDTH } from '../../src/core/schema';
import { DAY, HOUR, stamp } from '../../src/core/time';
import { makeBackup, readManifest, restoreBackup } from '../../src/data/backup';
import { MemoryStore } from '../../src/data/memory';
import { filledFrom, joinSpans, missingSpans } from '../../src/data/spans';
import { DEFAULT_SETTINGS, loadedFrom, readMeta, snapshotsOf } from '../../src/data/store';
import { FIRST_CHOICE, judgeView, resolveScope, type Scope } from '../../src/ui/scope';
import { bytes, every, H, line, type People, snaps, table, text } from './helpers';

const names = Array.from({ length: 20 }, (_, i) => `사람${i}`);
/** 모두가 같은 총량을 갖는 파일들 */
const crowd = (totals: number[], who = names, hours = 6) => snaps(every(hours, totals.length), Object.fromEntries(who.map((n) => [n, totals])) as People);

describe('시즌 나누기', () => {
  const marks = [{ end: H(10), name: '시즌 1' }, { end: H(20), name: '시즌 2' }];
  test('한 번도 나누지 않으면 모든 자료가 현재 시즌이다', () => {
    expect(seasonsOf([])).toEqual([{ name: '현재 시즌', after: -Infinity, until: Infinity, archived: false }]);
    expect(seasonAt([], Date.UTC(2001, 0, 1)).archived).toBe(false);
  });
  test('마지막 파일까지가 지난 시즌이고, 1초라도 뒤면 다음 시즌이다', () => {
    expect([H(-999), H(10), H(10) + 1000, H(20), H(20) + 1000, H(999)].map((t) => seasonAt(marks, t).name)).toEqual(['시즌 1', '시즌 1', '시즌 2', '시즌 2', '현재 시즌', '현재 시즌']);
    for (const t of [H(9), H(10), H(11), H(20), H(21)]) expect(seasonsOf(marks).filter((s) => inSeason(s, t))).toHaveLength(1);
  });
  test('이름', () => {
    expect([nextName([]), nextName(marks), nextName([{ end: 1, name: '시즌 2' }])]).toEqual(['시즌 1', '시즌 3', '시즌 3']);
    expect(closeSeason([], -Infinity, H(1), '  ')).toEqual([{ end: H(1), name: '시즌 1' }]);
    expect(renameSeason(marks, H(10), ' 봄  시즌 ')![0].name).toBe('봄 시즌');
    expect([renameSeason(marks, H(11), '가'), renameSeason(marks, H(10), ' ')]).toEqual([null, null]);
  });
  test('본 것과 달라졌거나 순서가 맞지 않으면 바꾸지 않는다', () => {
    expect(closeSeason(marks, H(10), H(30), '늦은 사람')).toBeNull();
    expect(closeSeason(marks, H(20), H(20), '빈 시즌')).toBeNull();
    expect(closeSeason(marks, H(20), H(30), '')!.at(-1)).toEqual({ end: H(30), name: '시즌 3' });
    expect(reopenSeason(marks, H(10))).toBeNull();
    expect(reopenSeason(marks, H(20))).toEqual(marks.slice(0, 1));
    expect([extendSeason(marks, H(10), H(12)), extendSeason(marks, H(20), H(19)), extendSeason(marks, H(20), H(25))!.at(-1)!.end]).toEqual([null, null, H(25)]);
  });
  test('백업의 시즌은 이 방의 구분을 바꾸지 않고 뒤에만 붙는다', () => {
    expect(mergeMarks([], marks)).toEqual(marks);
    expect(mergeMarks(marks, [{ end: H(5), name: '옛것' }, { end: H(22), name: '시즌 2' }, { end: H(30), name: '새것' }])).toEqual([...marks, { end: H(30), name: '새것' }]);
  });
  test('저장된 글이 이상해도 읽을 수 있는 것만 쓴다', () => {
    expect([readMeta.marks(undefined), readMeta.marks('엉뚱'), readMeta.marks('{"resetDay":1}'), readMeta.marks('{"seasons":[]}')]).toEqual([null, null, null, []]);
    expect(readMeta.marks(JSON.stringify({ seasons: [[stamp(H(20)), '나'], [stamp(H(10)), '가'], ['x', '다'], 5, null, [stamp(H(30)), ' ']] }))).toEqual([{ end: H(10), name: '가' }, { end: H(20), name: '나' }]);
  });
});

describe('새 시즌 알아채기', () => {
  test('대부분의 총량이 한꺼번에 크게 줄면 알아챈다', () => {
    const s = crowd([9e6, 9.1e6, 9.2e6, 1e4, 3e4]);
    expect(findReset(s)).toEqual({ before: s[2].t, after: s[3].t });
    // 사람이 절반쯤 바뀌어도, 막 올린 파일이 새 시즌의 유일한 파일이어도
    const half = snaps(every(6, 3), Object.fromEntries([...names.map((n, i) => [n, [9e6, 9.1e6, i < 10 ? 100 : null]]), ...names.map((_, i) => [`새${i}`, [null, null, 50]])]) as People);
    expect(findReset(half)?.after).toBe(half[2].t);
  });
  test('월요일의 주간 초기화는 시즌이 아니다', () => {
    const s = crowd([9e6, 9.1e6, 9.2e6]);
    s.forEach(({ sheet }, k) => { for (let r = 0; r < names.length; r++) for (let c = 0; c < 4; c++) sheet.values[r * WIDTH + c] = k === 1 ? 0 : 5e5; });
    expect(findReset(s)).toBeNull();
    const { snapshots } = simulate({ days: 21 }); // 월요일이 세 번 들어 있다
    expect(findReset(snapshots)).toBeNull();
  });
  test('몇 명만 줄거나, 겹치는 사람이 거의 없거나, 조금만 줄면 아니다', () => {
    const few = snaps(every(6, 3), Object.fromEntries(names.map((n, i) => [n, i < 6 ? [9e6, 0, 100] : [9e6, 9.1e6, 9.2e6]])) as People);
    expect(findReset(few)).toBeNull();
    const strangers = snaps(every(6, 2), Object.fromEntries([...names.map((n, i) => [n, [9e6, i < 5 ? 10 : null]]), ...names.map((_, i) => [`남${i}`, [null, 9e6]])]) as People);
    expect(findReset(strangers)).toBeNull();
    expect(compareSheets(strangers[0].sheet, strangers[1].sheet)).toBe('unclear');
    expect(findReset(crowd([9e6, 8e6, 8.1e6]))).toBeNull();
    expect(findReset(crowd([9e6, 10], names.slice(0, 4)))).toBeNull();
  });
  test('파일 하나만 잘못된 것은 아니다', () => {
    expect(findReset(crowd([9e6, 9.1e6, 100, 9.2e6]))).toBeNull();
    expect(findReset(crowd([3e6, 9e9, 3.1e6, 3.2e6]))).toBeNull();
  });
  test('마감한 뒤에 온 지난 시즌 파일을 알아본다', () => {
    const s = crowd([9e6, 9.1e6, 9.2e6, 1e4, 3e4]);
    expect(findLeftover(s[0], s.slice(1))).toEqual({ to: s[2].t, count: 2 });
    expect(findLeftover(s[2], s.slice(3))).toBeNull();
    expect(findLeftover(s[2], [])).toBeNull();
    expect(findLeftover(undefined, s)).toBeNull();
  });
});

describe('창고', () => {
  let store: MemoryStore;
  const put = async (t: number, contrib: number, on = true, to = store) => {
    const raw = bytes(text(names.map((n) => line(n, { contrib }))));
    return to.upload(raw, await parseCsv(raw), t, '합성.csv', on);
  };
  const at = (t: number) => store.state.files.find((f) => f.t === t)!.id;
  const current = () => seasonsOf(store.state.marks).at(-1)!;
  beforeEach(async () => { store = new MemoryStore(); await store.start(); for (const h of [0, 10, 20]) await put(H(h), 1000 + h); });

  test('이미 자료가 있는 방은 그대로 현재 시즌이고, 분석도 전과 같다', () => {
    expect(store.state.marks).toEqual([]);
    expect(snapshotsOf(store.state, current())).toEqual(snapshotsOf(store.state));
    const ds = buildDataset(simulate().snapshots)!;
    expect(resolveScope(ds, FIRST_CHOICE, [], DEFAULT_SETTINGS, current())).toEqual(resolveScope(ds, FIRST_CHOICE, [], DEFAULT_SETTINGS));
  });
  test('마감해도 파일은 그대로이고, 늦게 올린 지난 시즌 파일은 지난 시즌에 들어간다', async () => {
    const before = store.state.files;
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    expect(store.state.files).toBe(before);
    await put(H(5), 1005);
    await put(H(30), 5);
    const [old, now] = seasonsOf(store.state.marks).map((s) => snapshotsOf(store.state, s).map((x) => x.t));
    expect([old, now]).toEqual([[H(0), H(5), H(10)], [H(20), H(30)]]);
  });
  test('두 사람이 함께 마감하면 한 번만 된다', async () => {
    const r = await Promise.allSettled([store.closeSeason(-Infinity, H(20), '가'), store.closeSeason(-Infinity, H(10), '나')]);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
    expect((r[1] as PromiseRejectedResult).reason.kind).toBe('season');
    expect(store.state.marks).toEqual([{ end: H(20), name: '가' }]);
  });
  test('보관된 자료는 지울 수 없고, 마감을 취소하면 지울 수 있다', async () => {
    await store.trash([at(H(0))]);
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    await expect(store.trash([at(H(10))])).rejects.toMatchObject({ kind: 'archived' });
    await expect(store.purge([at(H(0))])).rejects.toMatchObject({ kind: 'archived' });
    await store.trash([at(H(20))]);
    expect(store.state.files.map((f) => [f.on, f.empty])).toEqual([[false, false], [true, false], [false, false]]);
    await store.reopenSeason(H(10));
    await store.trash([at(H(10))]);
    expect(store.state.files.some((f) => f.on)).toBe(false);
  });
  test('방금 잘못 올린 것은 지난 시즌이라도 되돌린다', async () => {
    await store.closeSeason(-Infinity, H(20), '시즌 1');
    await put(H(5), 7);
    await store.trash([at(H(5))], true);
    expect(store.entry(at(H(5))).on).toBe(false);
  });
  test('설정을 저장해도 시즌이 남고, 시즌을 바꿔도 설정이 남는다', async () => {
    await store.saveSettings({ ...DEFAULT_SETTINGS, resetDay: 3 });
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    await store.saveSettings({ ...store.state.settings, resetHour: 5 });
    await store.renameSeason(H(10), '봄');
    expect(store.state.settings).toEqual({ ...DEFAULT_SETTINGS, resetDay: 3, resetHour: 5 });
    expect(store.state.marks).toEqual([{ end: H(10), name: '봄' }]);
  });

  const pack = async (season?: ReturnType<typeof current>) => new Uint8Array(await (await makeBackup(store, undefined, season)).arrayBuffer());
  const empty = async () => { const s = new MemoryStore(); await s.start(); return s; };
  test('백업에 시즌이 들어가고, 되살리기는 이미 나눈 시즌을 바꾸지 않는다', async () => {
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    const zip = await pack(), room = await empty();
    expect(await restoreBackup(room, zip)).toMatchObject({ saved: 3, seasons: 1, failed: [] });
    expect(room.state.marks).toEqual(store.state.marks);
    expect(await restoreBackup(room, zip)).toMatchObject({ saved: 0, skipped: 3, seasons: 0 });
    const other = await empty();
    await put(H(0), 777, true, other);
    await other.closeSeason(-Infinity, H(0), '다른 이름');
    await restoreBackup(other, zip);
    expect(other.state.marks).toEqual([{ end: H(0), name: '다른 이름' }, { end: H(10), name: '시즌 1' }]);
    expect(other.state.files.find((f) => f.t === H(0))!.sheet!.values[4]).toBe(777); // 있던 자료를 덮지 않는다
  });
  test('시즌 정보가 없는 예전 백업도 읽는다', async () => {
    const files = unzipSync(await pack()), { seasons, ...old } = JSON.parse(strFromU8(files['backup.json']));
    expect(seasons).toEqual([]);
    const zip = zipSync({ ...files, 'backup.json': strToU8(JSON.stringify(old)) }), room = await empty();
    expect(await restoreBackup(room, zip)).toEqual({ saved: 3, skipped: 0, failed: [], seasons: 0 });
    expect(room.state.marks).toEqual([]);
    // 시즌을 나눈 방에 예전 백업을 넣어도 구분이 남는다
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    await restoreBackup(store, zip);
    expect(store.state.marks).toHaveLength(1);
  });
  test('시즌 하나만 묶어 받고 되살린다', async () => {
    await store.changeLinks(() => [{ oldName: '가', newName: '나', at: H(5) }, { oldName: '다', newName: '라', at: H(15) }]);
    await store.closeSeason(-Infinity, H(10), '시즌 1');
    const [first, now] = seasonsOf(store.state.marks), m = readManifest(await pack(first));
    expect([m.files.map((f) => f.t), m.links.length, m.seasons]).toEqual([[stamp(H(0)), stamp(H(10))], 1, [[stamp(H(10)), '시즌 1']]]);
    expect(readManifest(await pack(now)).files.map((f) => f.t)).toEqual([stamp(H(20))]);
    const room = await empty();
    await restoreBackup(room, await pack(first));
    await restoreBackup(room, await pack(now));
    expect([room.state.files.length, room.state.marks]).toEqual([3, store.state.marks]);
  });
});

test('받아 둔 때', () => {
  expect(joinSpans([[5, 7], [1, 3], [3, 5], [9, Infinity], [8, 8]])).toEqual([[1, 7], [9, Infinity]]);
  expect(missingSpans([[3, 5], [8, Infinity]], -Infinity, Infinity)).toEqual([[-Infinity, 3], [5, 8]]);
  expect(missingSpans([[3, 5]], 3, 5)).toEqual([]);
  expect([filledFrom([[3, 5], [8, Infinity]], Infinity), filledFrom([[3, 5]], 5), filledFrom([[3, 5]], 6)]).toEqual([8, 3, Infinity]);
  const s = { ...new MemoryStore().state, from: H(20), spans: [[H(5), H(10) + 1000]] as [number, number][] };
  const [a, b, c] = seasonsOf([{ end: H(10), name: '1' }, { end: H(15), name: '2' }]);
  expect([loadedFrom(s, a), loadedFrom(s, b), loadedFrom(s, c)]).toEqual([H(5), Infinity, H(20)]);
  // 새 기기는 지난 시즌의 마지막 파일 하나를 현재 시즌과 함께 받는다. 그것만으로 지난 시즌을 다 받은 것으로 치면 안 된다.
  expect(loadedFrom({ ...s, from: H(10), spans: [] }, a)).toBe(Infinity);
});

describe('분석이 섞이지 않는다', () => {
  const { snapshots, marks } = simulateSeasons(Date.UTC(2026, 10, 30, 23, 0, 12), 60);
  const [old, now] = seasonsOf(marks), of = (s: typeof old) => snapshots.filter((x) => inSeason(s, x.t));
  test('체험 자료: 새 시즌이 시작된 곳을 정확히 찾고, 나누면 더는 묻지 않는다', () => {
    expect(findReset(snapshots)).toEqual({ before: old.until, after: of(now)[0].t });
    expect([findReset(of(old)), findReset(of(now)), findLeftover(of(old).at(-1), of(now))]).toEqual([null, null, null]);
  });
  test('시즌 초기화를 주간 초기화 설정이 틀린 것으로 알리지 않는다', () => {
    const checks = checkWeekReset(buildDataset(snapshots)!, 0, 0);
    expect(checks.length).toBeGreaterThan(3);
    expect(checks.every((c) => c.matches)).toBe(true);
  });
  test('어떤 기간을 골라도 시즌 경계를 넘지 않는다', () => {
    for (const s of [old, now]) {
      const ds = buildDataset(of(s))!;
      expect(ds.resets).toEqual([]);
      expect([...findEvents(ds)].every((e) => inSeason(s, e.t))).toBe(true);
      expect(renameCandidates(ds).every((c) => inSeason(s, c.at))).toBe(true);
      for (const range of ['1d', '7d', '30d', 'week', 'month', 'all'] as const) {
        for (const unit of ['auto', 'interval', 'd1', 'w1', 'm1', 'whole'] as const) {
          const r = resolveScope(ds, { ...FIRST_CHOICE, range, unit }, [], DEFAULT_SETTINGS, s) as Scope;
          expect(r.shown.every(([, p]) => p.start >= s.after && p.end <= s.until && p.start < p.end), `${range} ${unit}`).toBe(true);
          expect(judgeView(ds, r, '공헌').rows.every((x) => x.gain >= 0)).toBe(true);
        }
      }
    }
    const ds = buildDataset(of(now))!;
    expect(judgeView(ds, resolveScope(ds, FIRST_CHOICE, [], DEFAULT_SETTINGS, now) as Scope, '전공').rows.find((r) => r.member === PLANTED.surge)!.verdict).toBe('surge');
  });
});

describe('시즌끼리 비교', () => {
  // 하루 간격 파일. 지난 시즌은 하루 100씩 10일, 새 시즌은 하루 150씩 4일
  const days = (n: number, start: number, each: number) => Array.from({ length: n + 1 }, (_, i) => start + each * i);
  const old = table(every(24, 11), { 꾸준: days(10, 0, 100), 떠남: days(10, 0, 50), 늦게옴: days(10, 0, 10).map((x, i) => (i < 6 ? null : x)), 쉼: days(10, 0, 0) });
  const now = table(every(24, 5), { 꾸준: days(4, 0, 150), 새사람: days(4, 0, 70), 늦게옴: days(4, 0, 20), 쉼: days(4, 0, 30) });
  const of = (r: ReturnType<typeof compareSeasons>, m: string) => r.pairs.find((p) => p.member === m)!;
  test('전체 획득량, 하루 평균, 증감과 증감률', () => {
    const r = compareSeasons(old, now, '공헌'), a = of(r, '꾸준');
    expect([r.old.days, r.now.days]).toEqual([10, 4]);
    expect([a.old!.gain, a.now!.gain]).toEqual([1000, 600]);
    expect([a.old!.daily, a.now!.daily, a.diff, a.pct].map((x) => +x.toFixed(6))).toEqual([100, 150, 50, 50]);
    expect(of(r, '쉼').diff).toBeCloseTo(30);
    expect(of(r, '쉼').pct).toBeNaN(); // 0에서 늘어난 것은 비율로 말할 수 없다
  });
  test('같은 일수까지만 견준다', () => {
    const r = compareSeasons(old, now, '공헌', 4), a = of(r, '꾸준');
    expect([r.old.days, r.now.days, a.old!.gain, a.now!.gain]).toEqual([4, 4, 400, 600]);
    const late = of(r, '늦게옴'); // 지난 시즌 6일째에 왔으므로 앞의 4일에는 기록이 없다. 0이 아니다.
    expect([late.where, late.old!.gain, late.diff]).toEqual(['both', NaN, NaN]);
    expect(late.old!.short).toBe(true);
  });
  test('한 시즌에만 있는 사람은 0으로 치지 않고 따로 둔다', () => {
    const r = compareSeasons(old, now, '공헌');
    expect([of(r, '새사람').where, of(r, '새사람').old, of(r, '떠남').where, of(r, '떠남').now, of(r, '떠남').diff]).toEqual(['new', undefined, 'gone', undefined, NaN]);
  });
  test('첫 파일이 늦었으면 며칠치가 빠졌는지 안다', () => {
    const late = table(every(24, 5), { 가: days(4, 500, 100), 나: days(4, 1000, 200) });
    expect(compareSeasons(late, now, '공헌').old.late).toBeCloseTo(5);
    expect(compareSeasons(late, now, '공헌').now.late).toBeCloseTo(0);
  });
  test('시즌 사이에 이름을 이어 두었으면 같은 사람으로 본다', () => {
    const links = [{ oldName: '옛', newName: '새', at: H(500) }];
    const a = table(every(24, 3), { 옛: [0, 10, 20] }, links), b = buildDataset(snaps([H(600), H(624)], { 새: [0, 30] }), links)!;
    expect(compareSeasons(a, b, '공헌').pairs.map((p) => [p.member, p.where])).toEqual([['새', 'both']]);
  });
  test('파일이 하나뿐이면 값을 지어내지 않는다', () => {
    const one = table([H(0)], { 꾸준: [5] }), p = of(compareSeasons(old, one, '공헌'), '꾸준');
    expect([p.now!.gain, p.now!.total, p.diff]).toEqual([NaN, 5, NaN]);
  });
  test('긴 시즌도 경계 밖을 보지 않는다', () => expect(compareSeasons(old, now, '전공', 999).old.days * DAY).toBe(240 * HOUR));
});
