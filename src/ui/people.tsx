/** 전체 명단: 한 기간의 순위표와, 여러 기간을 나란히 놓은 표 */
import { useMemo, useState } from 'preact/hooks';
import { fullHours, isPartial, latest } from '../core/analysis';
import { useColors } from './chart';
import { Chips, Empty, PersonName, PickBox, useApp } from './common';
import { Controls, GuildChips, PeriodStepper } from './controls';
import { HourChart } from './member';
import { judgeView, labelOf, type PersonRow, shownRates, sortGuilds } from './scope';
import { type Column, Table } from './table';
import { basisText, compared, noteText, num, verdictWords } from './words';

type Filter = 'all' | 'changed' | 'zero' | 'unknown';

export function People() {
  const { ds, scope, choice } = useApp();
  const [word, setWord] = useState(''), [filter, setFilter] = useState<Filter>('all'), [view, setView] = useState<'one' | 'many'>('one');
  const colors = useColors();
  const guilds = useMemo(() => (ds ? sortGuilds(latest(ds).map((r) => r.guild)) : []), [ds]);
  if (!ds || ds.times.length < 2 || !scope) return <NeedFiles />;
  const ok = 'error' in scope ? null : scope;
  const match = (name: string, guild: string) => name.toLowerCase().includes(word.trim().toLowerCase()) && (!choice.guilds.length || choice.guilds.includes(guild));
  return (
    <>
      <Controls />
      {ok && (() => {
        const result = judgeView(ds, ok, choice.metric);
        const base = result.rows.filter((r) => match(r.member, r.guild));
        const tests: Record<Filter, (r: PersonRow) => boolean> = {
          all: () => true, changed: (r) => r.verdict === 'surge' || r.verdict === 'drop', zero: (r) => r.gain === 0, unknown: (r) => r.verdict === 'lack' || r.verdict === 'partial',
        };
        const count = (f: Filter) => base.filter(tests[f]).length;
        return (
          <section class="card">
            <div class="watch-head"><h2>전체 명단</h2>
              <Chips label="보는 방법" small options={[['one', '한 기간의 순위'], ['many', '기간마다 나란히']] as const} value={view} onPick={setView} /></div>
            <div class="row filters">
              <label class="search"><span class="sr">이름 찾기</span><input type="search" placeholder="이름 찾기" value={word} onInput={(e) => setWord(e.currentTarget.value)} /></label>
              <GuildChips guilds={guilds} />
            </div>
            {view === 'one' ? (
              <>
                <p class="sub"><PeriodStepper scope={ok} /> {basisText(result.basis, fullHours(ok.view))}</p>
                <Chips<Filter> label="누구를 볼까요" small value={filter} onPick={setFilter}
                  options={[['all', `모두 ${count('all')}`], ['changed', `크게 변한 사람 ${count('changed')}`], ['zero', `0인 사람 ${count('zero')}`], ['unknown', `아직 모르는 사람 ${count('unknown')}`]]} />
                <Rank rows={base.filter(tests[filter])} />
              </>
            ) : <Matrix match={match} />}
            <p class="hint">이름을 누르면 자세히 볼 수 있어요. 앞의 네모를 체크하면 여러 명을 겹쳐서 비교해요.</p>
          </section>
        );
      })()}
      {ok && <section class="card"><h2>하루 중 언제 많이 벌까요?</h2><HourChart scope={ok} people={[]} colors={colors.people} /></section>}
    </>
  );
}

export function NeedFiles() {
  const { season } = useApp();
  if (season.archived) return <section class="card"><h2>볼 것이 없어요</h2><Empty>‘{season.name}’에는 서로 견줄 파일이 2개 이상 없어요.</Empty></section>;
  return <section class="card"><h2>아직 볼 것이 없어요</h2><Empty>서로 다른 시각의 파일이 2개 이상 있어야 해요. 첫 화면에서 CSV를 올려 주세요.</Empty></section>;
}

function Rank({ rows }: { rows: PersonRow[] }) {
  const { season, scope, choice } = useApp(), VERDICT = verdictWords(season.archived);
  if (!scope || 'error' in scope) return null;
  const columns: Column<PersonRow>[] = [
    { key: 'rank', title: '순위', value: (r) => r.rank },
    { key: 'name', title: '이름', value: (r) => r.member, show: (r) => <PersonName name={r.member} />, fixed: true },
    { key: 'gain', title: `번 ${choice.metric}`, value: (r) => Math.round(r.gain), show: (r) => <>{num(r.gain)}{r.estimated && <small> 추정</small>}</> },
    { key: 'change', title: '평소와 비교', value: (r) => (Number.isFinite(r.change) ? Math.round(r.change) : null), show: (r) => compared(r.rate, r.usual) },
    { key: 'state', title: '상태', value: (r) => VERDICT[r.verdict].short, show: (r) => <span class={`badge ${VERDICT[r.verdict].tone}`} title={r.note ? noteText(r, scope.params.minHistory) : VERDICT[r.verdict].long}>{VERDICT[r.verdict].icon} {VERDICT[r.verdict].short}</span> },
    ...(scope.compare ? [{ key: 'before', title: `${scope.compareName}과 비교`, value: (r: PersonRow) => (r.before > 0 ? Math.round((r.rate / r.before - 1) * 100) : null), show: (r: PersonRow) => compared(r.rate, r.before, scope.compareName) }] : []),
    { key: 'guild', title: '문벌', value: (r) => r.guild },
    { key: 'rate', title: '시간당', value: (r) => +r.rate.toFixed(1), show: (r) => num(r.rate) },
    { key: 'usual', title: '평소 시간당', value: (r) => (Number.isFinite(r.usual) ? +r.usual.toFixed(1) : null), show: (r) => num(r.usual) },
    { key: 'power', title: '세력치', value: (r) => r.power, show: (r) => r.power.toLocaleString('ko-KR') },
  ];
  return rows.length ? <Table key={choice.metric} columns={columns} rows={rows} rowKey={(r) => r.member} first="rank" desc={false} file={`명단_${choice.metric}`} before={(r) => <PickBox name={r.member} />} />
    : <Empty>조건에 맞는 사람이 없어요.</Empty>;
}

interface Line { member: string; guild: string; total: number; values: number[]; estimated: boolean[] }
const MAX_COLUMNS = 30;

function Matrix({ match }: { match: (name: string, guild: string) => boolean }) {
  const { ds, season, scope, choice } = useApp();
  if (!ds || !scope || 'error' in scope) return null;
  const r = shownRates(ds, scope, choice.metric);
  const recent = scope.shown.map((_, j) => j).reverse().slice(0, MAX_COLUMNS);
  const rows = ds.members.flatMap((member, i): Line[] => {
    const guild = ds.records.get(member)!.at(-1)!.guild;
    if (!match(member, guild)) return [];
    const values = scope.shown.map((_, j) => r.gain[i * r.cols + j]);
    if (!values.some(Number.isFinite)) return [];
    return [{ member, guild, values, total: values.reduce((s, x) => s + (x || 0), 0), estimated: scope.shown.map((_, j) => !!r.estimated[i * r.cols + j]) }];
  });
  const columns: Column<Line>[] = [
    { key: 'name', title: '이름', value: (l) => l.member, show: (l) => <PersonName name={l.member} />, fixed: true },
    { key: 'guild', title: '문벌', value: (l) => l.guild },
    { key: 'total', title: '모두 더해서', value: (l) => Math.round(l.total), show: (l) => <b>{num(l.total)}</b> },
    ...recent.map((j): Column<Line> => ({
      key: `p${j}`, title: `${labelOf(scope.shown[j][1])}${isPartial(ds, scope.shown[j][1]) ? (season.archived ? ' (일부만)' : ' (진행 중)') : ''}`,
      value: (l) => (Number.isFinite(l.values[j]) ? Math.round(l.values[j]) : null), show: (l) => <>{num(l.values[j])}{l.estimated[j] && <small title="앞뒤 파일로 나눠 계산한 추정값"> 추정</small>}</>,
    })),
  ];
  return (
    <>
      {scope.shown.length > MAX_COLUMNS && <p class="notice">최근 {MAX_COLUMNS}칸만 보여드려요. 다 보려면 ‘나눠 보기’를 더 길게 골라 주세요.</p>}
      {rows.length ? <Table key={`${scope.start}${scope.unitKey}`} columns={columns} rows={rows} rowKey={(l) => l.member} first="total" file={`기간별_${choice.metric}`} before={(l) => <PickBox name={l.member} />} /> : <Empty>조건에 맞는 사람이 없어요.</Empty>}
    </>
  );
}
