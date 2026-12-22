/** 한 사람을 자세히 보거나 여러 명을 겹쳐서 비교하는 창 */
import { useMemo, useState } from 'preact/hooks';
import { hourProfile, median, value } from '../core/analysis';
import { findEvents } from '../core/events';
import { METRICS, type Metric, POWER_COL, totalCol } from '../core/schema';
import { fmt } from '../core/time';
import { Legend, type Line, StepChart, useColors } from './chart';
import { Chips, Dialog, Empty, useApp } from './common';
import { Why, EventTable } from './home';
import { judgeView, labelOf, rangeNames, type Scope, shownRates, UNITS, verdicts } from './scope';
import { type Column, Table } from './table';
import { compared, num, verdictWords } from './words';

export function MemberDialog({ names, onClose }: { names: string[]; onClose: () => void }) {
  const { ds, season, scope, choice, choose } = useApp();
  const colors = useColors();
  const people = names.filter((n) => ds?.records.has(n));
  const title = people.length === 1 ? people[0] : `${people.length}명 비교`;
  if (!ds || !people.length) return <Dialog title="자료 없음" onClose={onClose}><Empty>이 사람의 자료가 없어요.</Empty></Dialog>;
  const last = ds.records.get(people[0])!.at(-1)!;
  const ok = scope && !('error' in scope) ? scope : null;
  return (
    <Dialog title={title} onClose={onClose} wide>
      {people.length === 1 && (
        <dl class="facts">
          <div><dt>문벌</dt><dd>{last.guild}</dd></div><div><dt>세력치</dt><dd>{value(last, POWER_COL).toLocaleString('ko-KR')}</dd></div>
          {METRICS.map((m) => <div key={m}><dt>{m} 총량</dt><dd>{num(value(last, totalCol(m)))}</dd></div>)}
        </dl>
      )}
      {people.length === 1 && last.t < ds.end && <p class="notice">{fmt(last.t)} 자료를 끝으로 명단에 없어요.</p>}
      {ds.times.length < 2 ? <Empty>파일이 2개 이상 있어야 변화를 볼 수 있어요.</Empty> : (
        <>
          <Chips label="기간" small options={rangeNames(season.archived).filter(([k]) => k !== 'custom' || choice.range === 'custom')} value={choice.range} onPick={(range) => choose({ range, target: null })} />
          <div class="line"><span class="line-name">나눠 보기</span><Chips label="나누는 단위" small options={UNITS.filter(([k]) => k !== 'custom' || choice.unit === 'custom')} value={ok?.unitKey ?? choice.unit} onPick={(unit) => choose({ unit, target: null })} /></div>
          {ok ? <Body scope={ok} people={people} colors={colors} /> : <Empty>{(scope as { error: string }).error}</Empty>}
        </>
      )}
    </Dialog>
  );
}

function Body({ scope, people, colors }: { scope: Scope; people: string[]; colors: ReturnType<typeof useColors> }) {
  const { ds, season, choice } = useApp(), VERDICT = verdictWords(season.archived);
  const [sum, setSum] = useState(false);
  const d = ds!, periods = scope.shown.map(([, p]) => p);
  const index = people.map((p) => d.members.indexOf(p));
  const guilds = new Set(people.map((p) => d.records.get(p)!.at(-1)!.guild));
  const guild = guilds.size === 1 ? [...guilds][0] : null;
  const mates = d.members.flatMap((m, i) => (d.records.get(m)!.at(-1)!.guild === guild ? [i] : []));
  const lines = (metric: Metric): Line[] => {
    const r = shownRates(d, scope, metric), source = sum ? r.gain : r.rate, marks = verdicts(d, scope, metric);
    const middle = (who: number[]) => periods.map((_, j) => median(who.map((i) => source[i * r.cols + j])));
    return [
      { name: '동맹의 가운데', color: colors.mute, dash: '6 4', values: middle(d.members.map((_, i) => i)) },
      ...(guild ? [{ name: `${guild}의 가운데`, color: colors.mute, dash: '2 3', values: middle(mates) }] : []),
      ...people.map((p, k) => ({ name: p, color: colors.people[k], values: periods.map((_, j) => source[index[k] * r.cols + j]), marks: marks.get(p) })),
    ];
  };
  const events = useMemo(() => findEvents(d, { stopHours: choice.stopHours, powerPct: choice.powerPct }).filter((e) => people.includes(e.member)), [d, people.join('\n')]);
  const order = [choice.metric, ...METRICS.filter((m) => m !== choice.metric)];
  const former = people.map((p) => [p, [...new Set(d.records.get(p)!.map((r) => r.name))]] as const).filter(([, n]) => n.length > 1);
  const all = Object.fromEntries(METRICS.map((m) => [m, lines(m)])) as Record<Metric, Line[]>;
  const result = judgeView(d, scope, choice.metric);
  const me = people.length === 1 ? result.rows.find((r) => r.member === people[0]) : undefined;
  type Row = { who: string; j: number };
  const rows = people.flatMap((who) => periods.map((_, j) => ({ who, j })).reverse()).filter(({ who, j }) => METRICS.some((m) => Number.isFinite(shownRates(d, scope, m).gain[d.members.indexOf(who) * periods.length + j])));
  const gain = (m: Metric, r: Row) => shownRates(d, scope, m).gain[d.members.indexOf(r.who) * periods.length + r.j];
  return (
    <>
      {me && (
        <div class="mine"><p><b>{labelOf(scope.view)}</b> · {choice.metric}: <span class={`badge ${VERDICT[me.verdict].tone}`}>{VERDICT[me.verdict].icon} {VERDICT[me.verdict].short}</span> {compared(me.rate, me.usual)}</p>
          <details><summary>왜 이렇게 나왔나요?</summary><Why row={me} result={result} scope={scope} /></details></div>
      )}
      <div class="line"><span class="line-name">그래프</span><Chips<number> label="그래프 값" small options={[[0, '시간당'], [1, '기간마다 번 양']]} value={sum ? 1 : 0} onPick={(v) => setSum(!!v)} /></div>
      <Legend lines={all[choice.metric]} />
      <div class="charts">{order.map((m) => <StepChart key={m} title={m} periods={periods} lines={all[m]} unit={sum ? '기간마다 번 양' : '시간당'} labels={(i) => labelOf(periods[i])} />)}</div>
      <p class="hint">▲ 크게 늘었을 때, ▼ 크게 줄었을 때예요. 선이 끊긴 곳은 자료가 없거나 총량이 줄어 계산에서 뺀 곳이에요.</p>
      <h3>하루 중 언제 {choice.metric}을 벌까요?</h3>
      <HourChart scope={scope} people={people} colors={colors.people} />
      <h3>기간마다 번 양</h3>
      <Table<Row> rows={rows} rowKey={(r) => `${r.who}${r.j}`} limit={12} file="개인_기간별" columns={[
        ...(people.length > 1 ? [{ key: 'who', title: '이름', value: (r: Row) => r.who, fixed: true }] : []),
        { key: 'p', title: '기간', value: (r) => labelOf(periods[r.j]), noSort: true },
        ...METRICS.map((m): Column<Row> => ({
          key: m, title: m, value: (r) => (Number.isFinite(gain(m, r)) ? Math.round(gain(m, r)) : null),
          show: (r) => { const v = verdicts(d, scope, m).get(r.who)?.get(r.j); return <>{num(gain(m, r))}{v && <span class={`badge ${VERDICT[v].tone}`}>{VERDICT[v].icon}<span class="sr">{VERDICT[v].short}</span></span>}</>; },
        })),
        { key: 'n', title: '참고', noSort: true, value: (r) => [scope.partial[r.j] && (season.archived ? '일부만' : '진행 중'), shownRates(d, scope, choice.metric).estimated[d.members.indexOf(r.who) * periods.length + r.j] && '추정'].filter(Boolean).join(' · ') },
      ]} />
      <h3>있었던 일</h3>
      {events.length ? <EventTable events={events} file="개인_소식" person={people.length > 1} /> : <Empty>특별한 일이 없었어요.</Empty>}
      {former.map(([p, n]) => <p key={p} class="hint">{p}: 예전 이름 {n.filter((x) => x !== p).join(', ')}</p>)}
    </>
  );
}

/** 하루 중 시간대별로 번 양. 사람이 없으면 동맹 전체 */
export function HourChart({ scope, people, colors }: { scope: Scope; people: string[]; colors: string[] }) {
  const { ds, choice } = useApp();
  const [slot, setSlot] = useState(3);
  const all = useMemo(() => hourProfile(ds!, choice.metric, scope.start, scope.end, slot), [ds, scope, choice.metric, slot]);
  const each = useMemo(() => people.map((p) => hourProfile(ds!, choice.metric, scope.start, scope.end, slot, [p])), [ds, scope, choice.metric, slot, people.join('\n')]);
  const max = Math.max(...[all, ...each].flat().map((h) => h.rate || 0), 1e-9);
  const weak = all.filter((h) => h.trusted < 0.5);
  return (
    <>
      <Chips<number> label="시간대 폭" small options={[[1, '1시간씩'], [2, '2시간씩'], [3, '3시간씩'], [4, '4시간씩'], [6, '6시간씩']]} value={slot} onPick={setSlot} />
      <div class="hours" role="img" aria-label={all.map((h) => `${h.from}~${h.to}시 시간당 ${num(h.rate)}`).join(', ')}>
        {all.map((h, i) => (
          <div key={h.from} class={h.trusted < 0.5 ? 'weak' : ''} title={`${h.from}~${h.to}시: 동맹 평균 시간당 ${num(h.rate)}${people.map((p, k) => `, ${p} ${num(each[k][i].rate)}`).join('')}`}>
            <div class="stack">
              {people.length ? <>{people.map((p, k) => <i key={p} style={{ height: `${((each[k][i].rate || 0) / max) * 100}%`, background: colors[k] }} />)}<em style={{ bottom: `${((h.rate || 0) / max) * 100}%` }} /></>
                : <i style={{ height: `${((h.rate || 0) / max) * 100}%`, background: colors[0] }} />}
            </div>
            <span>{h.from}{slot > 1 ? `~${h.to}` : ''}</span>
          </div>
        ))}
      </div>
      <p class="hint">시간당 번 {choice.metric}이에요.{people.length > 0 && ' 가로 점선은 동맹 평균이에요.'}</p>
      {weak.length > 0 && <p class="notice">흐리게 보이는 시간({weak.map((h) => `${h.from}~${h.to}시`).join(', ')})은 파일이 드물게 올라와서 정확하지 않아요. 더 넓은 시간으로 묶어 보세요.</p>}
    </>
  );
}
