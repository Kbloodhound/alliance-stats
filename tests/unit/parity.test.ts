/** 첫 버전(Python)이 낸 답과 같은지 비교한다. 기대값은 tests/fixtures/make_expected.py로 만들었다. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import * as an from '../../src/core/analysis';
import * as ev from '../../src/core/events';
import { toCsv } from '../../src/core/export';
import { parseCsv } from '../../src/core/parse';
import { METRICS, type Metric } from '../../src/core/schema';
import { HOUR } from '../../src/core/time';

const data = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/parity.json.gz', import.meta.url))).toString());

const VERDICT: Record<string, string> = {
  급증: 'surge', 급감: 'drop', '동맹 전체 증가': 'allUp', '동맹 전체 감소': 'allDown', '동맹 대비 증가': 'relUp', '동맹 대비 감소': 'relDown',
  보통: 'normal', '데이터 부족': 'lack', '진행 중/일부': 'partial',
};
const noteCode = (s: string): string => (!s ? '' : s.includes('지난 기록') ? 'history' : s.includes('동맹원') ? 'peers' : s.includes('업로드 간격') ? 'coarse'
  : s.includes('관측 시간') ? 'coverage' : s.includes('10분') ? 'short' : 'partial');
const KIND = { op: '작계', between: '작계 사이', '': '' };
function basisText(b: an.Basis, inDay: boolean, min: number): string {
  const prefix = !b.kind ? '' : b.kindShort ? `${KIND[b.kind]} 기록이 모자라 전체 구간과 비교 · ` : `같은 종류(${KIND[b.kind]}) · `;
  const tier = b.tier === 'time' ? `${b.varied ? '비슷한 길이 · ' : ''}비슷한 시간대`
    : b.tier === 'length' ? (inDay ? '비슷한 길이(시간대는 다름)' : '비슷한 길이') : b.varied ? '길이·시간대가 다른 구간 포함(참고용)' : '앞선 같은 길이 묶음';
  void min;
  return `${prefix}${tier} ${b.chosen.length}개`;
}

/** 자료가 많으므로 하나씩 expect하지 않고, 처음 어긋난 곳을 모아 보여준다. */
function close(actual: ArrayLike<number | boolean>, expected: (number | boolean | null)[], what: string) {
  const wrong: string[] = [];
  if (actual.length !== expected.length) wrong.push(`개수 ${actual.length} != ${expected.length}`);
  for (let i = 0; i < expected.length; i++) {
    const a = Number(actual[i]), e = expected[i] === null ? NaN : Number(expected[i]);
    const same = Number.isNaN(e) ? !Number.isFinite(a) : Math.abs(a - e) <= 1e-6 * Math.max(1, Math.abs(e));
    if (!same) wrong.push(`[${i}] ${a} != ${e}`);
  }
  expect(wrong.slice(0, 5), what).toEqual([]);
}

for (const s of data.scenarios) {
  describe(`Python과 일치: ${s.name}`, async () => {
    const parsed = await Promise.all(s.files.map(([, text]: [number, string]) => parseCsv(new TextEncoder().encode(text))));
    const links: an.Link[] = s.links.map(([oldName, newName, at]: [string, string, number]) => ({ oldName, newName, at }));
    const tags: an.Tag[] = s.tags.map(([start, end, kind, name]: [number, number, 'op' | 'between', string]) => ({ start, end, kind, name }));
    const ds = an.buildDataset(parsed.map((p, i) => ({ t: s.files[i][0], sheet: p.sheet })), links)!;

    test('파일 읽기와 자료 준비', () => {
      expect(parsed.map((p) => p.hash)).toEqual(s.hashes);
      expect(ds.members).toEqual(s.members);
      expect(ds.times).toEqual(s.times);
      expect(ds.resets).toEqual(s.resets);
      expect(ds.linkConflicts.length > 0 ? 1 : 0).toBe(s.conflict);
      close([an.typicalGap(ds.times)], [s.gap], '간격');
    });

    s.grids.forEach((g: any, k: number) => test(`기간 나누기와 판정 ${k}: ${g.unit} ${g.n ?? ''}`, () => {
      const grid = g.unit === 'interval' ? an.intervalPeriods(ds.times, g.tags === false ? [] : tags, !!g.merge)
        : an.gridPeriods(ds.start, ds.end, g.unit, g.n, g.start, g.end, { align: g.align, weekReset: g.reset });
      const flat = (p: an.Period) => [p.start, p.end, p.fullStart, p.fullEnd, p.kind];
      expect(grid.map(flat)).toEqual(g.grid);
      const shown = an.clipPeriods(grid, g.start, g.end).filter(([, p]) => p.end > ds.start && p.start < ds.end);
      expect(shown.map(([i, p]) => [i, ...flat(p)])).toEqual(g.shown);
      expect(shown.map(([, p]) => an.isPartial(ds, p))).toEqual(g.partial);
      close([an.coarseShare(ds.times, g.start, g.end, an.fullHours(grid[0]))], [g.coarse], '잘게 나눈 비율');
      const pick = ds.members.filter((_, i) => i % 4 === 0);
      for (const e of g.rates) {
        const r = an.computeRates(ds, e.metric, shown.slice(-12).map(([, p]) => p), pick);
        for (const key of ['gain', 'covered', 'rate', 'estimated', 'gap'] as const) close(r[key], e[key], `${e.metric} ${key}`);
      }
      for (const e of g.judge) {
        const view = shown.find(([i]) => i === e.target)![1];
        const clipped = view.start !== view.fullStart || view.end !== view.fullEnd;
        const [z, minChangePct, maxHistory, minHistory] = e.params;
        const j = an.judge(ds, grid, an.computeRates(ds, e.metric, grid), e.target, { z, minChangePct, maxHistory, minHistory }, view,
          clipped ? an.computeRates(ds, e.metric, [view]) : undefined);
        const what = `${e.metric} ${e.target}`;
        expect(j.rows.map((r) => r.member), what).toEqual(e.members);
        expect(j.rows.map((r) => r.verdict), what).toEqual(e.verdict.map((v: string) => VERDICT[v]));
        expect(j.rows.map((r) => r.note), what).toEqual(e.note.map(noteCode));
        expect(basisText(j.basis, an.fullHours(grid[e.target]) < 20, minHistory), what).toBe(e.basis);
        close([j.allyChange, j.floor], [e.ally, e.floor], what);
        const cols: [keyof an.Row, string][] = [['gain', 'gain'], ['rate', 'rate'], ['usual', 'usual'], ['change', 'change'], ['zSelf', 'z_self'],
          ['zAlly', 'z_ally'], ['history', 'history'], ['estimated', 'estimated'], ['coarse', 'coarse']];
        for (const [mine, theirs] of cols) close(j.rows.map((r) => r[mine] as number), e[theirs], `${what} ${theirs}`);
      }
    }));

    test('특이사항, 멈춘 사람, 닉네임 후보', () => {
      const key = (t: number, m: string, g: string, type: string) => `${t} ${type} ${m} ${g}`;
      expect(ev.findEvents(ds).map((e) => key(e.t, e.member, e.guild, e.type)).sort())
        .toEqual(s.events.map(([t, m, g, type]: any) => key(t, m === '(동맹 전체)' ? '' : m, g, type)).sort());
      const runs = ev.idleRuns(ds);
      expect(runs.map((r) => [r.member, r.guild, r.start, r.last, r.end, r.activeBefore])).toEqual(s.idle.map((r: any) => [...r.slice(0, 5), r[6]]));
      close(runs.map((r) => r.hours), s.idle.map((r: any) => r[5]), '멈춘 시간');
      expect(ev.currentIdle(ds, 24).map((r) => r.member)).toEqual(s.current_idle.map((r: any) => r[0]));
      const c = ev.renameCandidates(ds);
      expect(c.map((x) => [x.oldName, x.newName, x.at])).toEqual(s.candidates.map((x: any) => x.slice(0, 3)));
      close(c.map((x) => x.score), s.candidates.map((x: any) => x[3]), '후보 점수');
    });

    test('작계 추천과 참여, 주간 초기화, 시간대', () => {
      const g = ev.suggestTags(ds, tags);
      expect(g.map((x) => [x.start, x.end, x.kind, x.name, x.suggestion])).toEqual(s.suggest.map((x: any) => [x[0], x[1], x[4], x[5], x[6]]));
      close(g.map((x) => x.rate), s.suggest.map((x: any) => x[3]), '동맹 시간당');
      const p = ev.participation(ds, tags, ds.start, ds.end);
      expect(p.ops.map((o) => [o.period.start, o.period.end, o.people, o.joined])).toEqual(s.ops.map((o: any) => o.slice(0, 4)));
      close(p.ops.flatMap((o) => [o.merit, o.contrib]), s.ops.flatMap((o: any) => o.slice(4)), '작계 합계');
      expect(p.people.map((x) => [x.member, x.guild, x.ops, x.joined, x.style])).toEqual(s.people.map((x: any) => [...x.slice(0, 4), x[10]]));
      close(p.people.flatMap((x) => [x.opShare, x.opMerit, x.opContrib, x.betweenShare, x.betweenMerit, x.betweenContrib]),
        s.people.flatMap((x: any) => x.slice(4, 10)), '참여율');
      for (const [day, hour, rows] of s.week) expect(ev.checkWeekReset(ds, day, hour).map((r) => [r.start, r.end, r.matches])).toEqual(rows);
      for (const [slot, who, rate, trusted] of s.hours) {
        const h = an.hourProfile(ds, '전공', ds.start + 7 * HOUR, ds.end, slot, who ?? undefined);
        close(h.map((x) => x.rate), rate, `시간대 ${slot}`);
        close(h.map((x) => x.trusted), trusted, `시간대 믿을 만함 ${slot}`);
      }
    });
  });
}

test('내려받기 CSV가 Python과 같다', () => {
  const names = ['=1+1', '+가', '-나', '@다', '라,마', '따"옴'];
  expect(toCsv(['회원', '값'], names.map((n, i) => [n, [-5, 1, 2, 3, 4, 5][i]]))).toBe(data.csv.replaceAll('\r\n', '\n'));
  expect(METRICS satisfies Metric[]).toHaveLength(4);
});
