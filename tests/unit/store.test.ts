/** 저장, 휴지통, 백업, 말로 바꾸기, 기간 고르기 */
import { unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { buildDataset } from '../../src/core/analysis';
import { demoCsv, PLANTED, simulate } from '../../src/core/demo';
import { parseCsv } from '../../src/core/parse';
import { DAY, HOUR, nowKst } from '../../src/core/time';
import { BackupError, makeBackup, readManifest, restoreBackup } from '../../src/data/backup';
import { problemOf } from '../../src/data/firestore';
import { MemoryStore } from '../../src/data/memory';
import { DEFAULT_SETTINGS, fileId, PROBLEM_TEXT, readMeta, snapshotsOf, type Store } from '../../src/data/store';
import { keyFrom, newKey } from '../../src/ui/room';
import { autoUnit, FIRST_CHOICE, judgeView, rangeOf, resolveScope, type Scope } from '../../src/ui/scope';
import { compared, num, stopped, VERDICT } from '../../src/ui/words';
import { bytes, H, line, text } from './helpers';

let store: Store;
const put = async (rows: (string | number)[][], t = H(0), on = true, to = store) => { const raw = bytes(text(rows)); return to.upload(raw, await parseCsv(raw), t, '합성.csv', on); };
beforeEach(async () => { store = new MemoryStore(); await store.start(); });
const active = (s = store) => s.state.files.filter((f) => f.on);

describe('올리기', () => {
  test('같은 파일은 건너뛰고, 같은 시각의 다른 내용은 덮어쓰지 않는다', async () => {
    expect((await put([line('가')])).status).toBe('saved');
    expect((await put([line('가')])).status).toBe('duplicate');
    const other = await put([line('나')]);
    expect(other.status).toBe('conflict');
    expect(other.message).toContain('먼저 있던 자료를 그대로');
    expect(active().map((f) => f.sheet!.names)).toEqual([['가']]);
    const twin = await put([line('가')], H(1));
    expect(twin.status).toBe('saved');
    expect(twin.warnings.join()).toContain('완전히 같아요');
  });
  test('미래와 너무 옛날 시각은 저장하지 않는다', async () => {
    expect((await put([line('가')], nowKst() + 2 * HOUR)).status).toBe('invalid');
    expect((await put([line('가')], Date.UTC(1999, 0, 1))).status).toBe('invalid');
    expect((await put([line('가')], nowKst() + HOUR / 2)).status).toBe('saved');
    expect(active()).toHaveLength(1);
  });
  test('원본은 한 글자도 바뀌지 않는다', async () => {
    const raw = bytes(`\ufeff${text([line('"쉼,표"')]).replaceAll('\n', '\r\n')}`), p = await parseCsv(raw);
    await store.upload(raw, p, H(0), '합성.csv');
    expect(await store.raw(fileId(H(0), p.hash))).toEqual(raw);
  });
  test('동시에 올려도 하나만 남는다', async () => {
    const all = await Promise.all(['가', '나', '다'].map((n) => put([line(n)])));
    expect(all.map((r) => r.status).sort()).toEqual(['conflict', 'conflict', 'saved']);
    expect(active()).toHaveLength(1);
  });
});

describe('휴지통', () => {
  test('넣고, 되돌리고, 완전히 지우고, 다시 올리기', async () => {
    await put([line('가')]);
    const [{ id }] = active();
    await store.trash([id]);
    expect(active()).toHaveLength(0);
    expect(snapshotsOf(store.state)).toEqual([]);
    expect(await store.restore(id)).toBe(true);
    await store.purge([id]); // 쓰고 있는 자료는 완전히 지울 수 없다
    expect(active()).toHaveLength(1);
    await store.trash([id]);
    expect((await put([line('가')])).status).toBe('restored');
    await store.trash([id]);
    await store.purge([id]);
    expect(store.entry(id).empty).toBe(true);
    expect((await put([line('가')])).status).toBe('saved');
  });
  test('그 자리에 다른 자료가 있으면 되돌리지 않는다', async () => {
    await put([line('가')]);
    const [{ id }] = active();
    await store.trash([id]);
    await put([line('나')]);
    expect(await store.restore(id)).toBe(false);
    expect(active().map((f) => f.sheet!.names[0])).toEqual(['나']);
  });
});

describe('백업', () => {
  const pack = async (s: Store) => new Uint8Array(await (await makeBackup(s)).arrayBuffer());
  test('빈 방에 되살리면 휴지통, 작계, 이름, 설정까지 같다', async () => {
    await put([line('가')], H(0));
    await put([line('가', { contrib: 5000 })], H(3));
    await put([line('버림')], H(5));
    await store.trash([active().at(-1)!.id]);
    await put([line('다른')], H(5));
    await store.changeTags(() => [{ start: H(0), end: H(3), kind: 'op', name: '공성' }]);
    await store.changeLinks(() => [{ oldName: '옛', newName: '새', at: H(1) }]);
    await store.saveSettings({ ...DEFAULT_SETTINGS, resetDay: 2 });
    const zip = await pack(store), room = new MemoryStore();
    await room.start();
    expect(await restoreBackup(room, zip)).toEqual({ saved: 4, skipped: 0, failed: [], seasons: 0 });
    const facts = (s: Store) => s.state.files.map((f) => [f.id, f.on, f.name, f.people]).sort();
    expect(facts(room)).toEqual(facts(store));
    expect([room.state.tags, room.state.links, room.state.settings]).toEqual([store.state.tags, store.state.links, store.state.settings]);
    for (const f of store.state.files) expect(await room.raw(f.id)).toEqual(await store.raw(f.id));
    expect(await restoreBackup(room, zip)).toEqual({ saved: 0, skipped: 4, failed: [], seasons: 0 });
    expect([room.state.tags.length, room.state.links.length]).toEqual([1, 1]);
    // 압축을 풀면 사람이 읽을 수 있는 이름이고, 그 이름으로 다시 올릴 수도 있다
    expect(Object.keys(unzipSync(zip))).toContain('자료/동맹 통계2026年03月02日03时00分00秒.csv'.normalize('NFC').replace('年', '년').replace('月', '월').replace('日', '일').replace('时', '시').replace('分', '분').replace('秒', '초'));
  });
  test('지금 있는 자료와 설정은 덮어쓰지 않는다', async () => {
    await put([line('가')]);
    const zip = await pack(store), room = new MemoryStore();
    await room.start();
    await put([line('다른사람')], H(0), true, room);
    await room.saveSettings({ ...DEFAULT_SETTINGS, resetDay: 4 });
    const r = await restoreBackup(room, zip);
    expect([r.saved, r.failed.length]).toEqual([0, 1]);
    expect(active(room).map((f) => f.sheet!.names[0])).toEqual(['다른사람']);
    expect(room.state.settings.resetDay).toBe(4);
  });
  test('다른 zip이나 손상된 파일은 거절한다', async () => {
    expect(() => readManifest(bytes('zip 아님'))).toThrow(BackupError);
    expect(() => readManifest(zipSync({ 'a.txt': bytes('x') }))).toThrow(BackupError);
    await put([line('가')]);
    const files = unzipSync(await pack(store)), name = Object.keys(files).find((n) => n.endsWith('.csv'))!;
    const room = new MemoryStore();
    await room.start();
    const r = await restoreBackup(room, zipSync({ ...files, [name]: bytes('망가진 내용') }));
    expect([r.saved, r.failed.length, room.state.files.length]).toEqual([0, 1, 0]);
  });
});

test('남이 저장한 이상한 꼬리표와 설정은 버린다', () => {
  expect(readMeta.tags('엉뚱한 글')).toEqual([]);
  expect(readMeta.tags('[["20260302000000","20260302010000","o","가"],["x","y","o"],["20260302010000","20260302000000","o",""],5,null]')).toHaveLength(1);
  expect(readMeta.links('[["가","가","20260302000000"],["가",7,"20260302000000"],["가","나","20260302000000"]]')).toHaveLength(1);
  expect(readMeta.settings('{"resetDay":99,"resetHour":"5","opMin":200,"opMax":100}')).toEqual(DEFAULT_SETTINGS);
  expect(readMeta.settings('null')).toEqual(DEFAULT_SETTINGS);
});

test('오류 글에는 저장소의 원문이 섞이지 않는다', () => {
  const of = (code: string) => problemOf(Object.assign(new Error('rooms/비밀키 permission'), { code }));
  expect([of('permission-denied'), of('unavailable'), of('not-found'), of('resource-exhausted'), of('뭐지')]).toEqual(['denied', 'offline', 'nodb', 'quota', 'unknown']);
  expect(Object.values(PROBLEM_TEXT).join()).not.toMatch(/Firestore|permission|quota|rooms/);
});

test('방 키', () => {
  const key = newKey();
  expect(key).toMatch(/^[A-Za-z0-9]{40}$/);
  expect(newKey()).not.toBe(key);
  for (const good of [key, ` ${key}\n`, `https://a.github.io/x/#r=${key}`, `여기요 https://a.github.io/x/#r=${key} 눌러요`]) expect(keyFrom(good)).toBe(key);
  for (const bad of ['', 'abc', `https://a.github.io/x/#r=${key.slice(0, 20)}`, `${key}/../x`, 'a'.repeat(65)]) expect(keyFrom(bad)).toBe('');
});

test('쉬운 말', () => {
  expect([[300, 100], [120, 100], [100, 100], [80, 100], [50, 100], [3, 100], [0, 100], [5, 0], [0, 0], [NaN, 1]].map(([a, b]) => compared(a, b))).toEqual([
    '평소보다 3배 많이', '평소보다 20% 많이', '평소와 비슷', '평소보다 20% 적게', '평소의 절반', '평소의 3%', '평소엔 벌었는데 이번엔 0', '평소엔 0이었는데 이번에 벌었음', '평소처럼 0', '비교할 자료 없음']);
  expect([12, 49, 100, 24 * 9].map(stopped)).toEqual(['12시간째 멈춤', '이틀째 멈춤', '나흘째 멈춤', '9일째 멈춤']);
  expect([0, 3.21, 999, 12345, 216e6, NaN].map(num)).toEqual(['0', '3.2', '999', '1.2만', '2.16억', '-']);
  expect(JSON.stringify(VERDICT)).not.toMatch(/스냅샷|묶음|MAD|임계|보간|급증|급감|z값/);
});

describe('기간 고르기', () => {
  const ds = buildDataset(simulate().snapshots)!, s = DEFAULT_SETTINGS;
  const scope = (patch: object) => resolveScope(ds, { ...FIRST_CHOICE, ...patch }, [], s);
  test('모든 기간과 단위 버튼이 결과나 안내를 준다', () => {
    for (const range of ['1d', '3d', '7d', '30d', 'week', 'month', 'all'] as const) {
      for (const unit of ['auto', 'interval', 'h1', 'h3', 'h6', 'd1', 'd3', 'd4', 'w1', 'm1', 'whole', 'custom'] as const) {
        const r = scope({ range, unit }) as Scope;
        expect('error' in r, `${range} ${unit}`).toBe(false);
        expect(r.view.end, `${range} ${unit}`).toBeGreaterThan(ds.start);
      }
    }
  });
  test('기본 화면은 마지막 하루를 꽉 찬 기간으로 본다', () => {
    const r = scope({}) as Scope;
    expect([r.unitKey, r.view.end, r.partial.some(Boolean)]).toEqual(['d1', ds.end, false]);
    const rows = judgeView(ds, r, '전공').rows;
    expect(rows.find((x) => x.member === PLANTED.surge)!.verdict).toBe('surge');
    expect(rows.find((x) => x.member === PLANTED.drop)!.verdict).toBe('drop');
  });
  test('이번 주는 설정한 요일과 시각에 시작한다', () => {
    const [a, b] = rangeOf({ start: 0, end: H(24 * 3 + 2) }, { ...FIRST_CHOICE, range: 'week' }, { ...s, resetDay: 3, resetHour: 5 });
    expect([a, b]).toEqual([H(24 * -4 + 5), H(24 * 3 + 5)]);
  });
  test('자료가 없는 때나 뒤집힌 기간은 쉬운 말로 안내한다', () => {
    expect(scope({ range: 'custom', start: ds.end + DAY, end: ds.end + 2 * DAY })).toHaveProperty('error');
    expect(scope({ range: 'custom', start: ds.end, end: ds.start })).toHaveProperty('error');
  });
  test('비교할 기간', () => {
    const week = scope({ compare: 'week' }) as Scope;
    expect(week.view.start - week.compare!.start).toBe(7 * DAY);
    expect((scope({}) as Scope).compare!.end).toBe((scope({}) as Scope).view.start);
    expect([24, 72, 168, 24 * 90].map(autoUnit)).toEqual(['interval', 'h6', 'd1', 'w1']);
  });
});

test('가상 CSV는 진짜 파일과 같은 검사를 통과한다', async () => {
  vi.useRealTimers();
  const { snapshots } = simulate({ days: 1 }), p = await parseCsv(bytes(demoCsv(snapshots[0].sheet)));
  expect(p.warnings).toEqual([]);
  expect(p.sheet).toEqual(snapshots[0].sheet);
});
