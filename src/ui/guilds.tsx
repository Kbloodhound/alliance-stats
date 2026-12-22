/** 문벌끼리 비교 */
import { latest } from '../core/analysis';
import { Bars, Legend, type Line, StepChart, useColors } from './chart';
import { useApp } from './common';
import { Controls, PeriodStepper } from './controls';
import { NeedFiles } from './people';
import { judgeView, labelOf, type PersonRow, shownRates, sortGuilds } from './scope';
import { Table } from './table';
import { num } from './words';

const FIXED = ['선발대', '일군단', '이군단', '삼군단'];

export function Guilds() {
  const { ds, scope, choice, choose, go } = useApp();
  const colors = useColors();
  if (!ds || ds.times.length < 2 || !scope) return <NeedFiles />;
  if ('error' in scope) return <Controls />;
  const metric = choice.metric, rows = judgeView(ds, scope, metric).rows;
  const names = sortGuilds(rows.map((r) => r.guild)).filter((g) => !choice.guilds.length || choice.guilds.includes(g));
  // 문벌마다 늘 같은 색. 색이 모자라면 회색으로 둔다.
  const slots = [...FIXED, ...sortGuilds(latest(ds).map((r) => r.guild)).filter((g) => !FIXED.includes(g) && g !== '없음')];
  const color = (g: string) => (slots.includes(g) ? colors.people[slots.indexOf(g)] : undefined) ?? colors.mute;
  const sum = (list: PersonRow[], f: (r: PersonRow) => number) => list.reduce((s, r) => s + f(r), 0);
  const stats = names.map((g) => {
    const list = rows.filter((r) => r.guild === g);
    return {
      g, people: list.length, gain: sum(list, (r) => r.gain), rate: sum(list, (r) => r.gain) / sum(list, (r) => r.covered), zero: list.filter((r) => r.gain === 0).length,
      up: list.filter((r) => r.verdict === 'surge').length, down: list.filter((r) => r.verdict === 'drop').length, power: sum(list, (r) => r.power) / list.length,
    };
  });
  type Stat = (typeof stats)[number];
  const r = shownRates(ds, scope, metric), periods = scope.shown.map(([, p]) => p);
  const now = ds.members.map((m) => ds.records.get(m)!.at(-1)!.guild);
  const lines: Line[] = names.map((g) => ({
    name: g, color: color(g), dash: g === '없음' ? '6 4' : undefined, values: periods.map((_, j) => {
      let gain = 0, hours = 0;
      now.forEach((x, i) => { if (x === g) { gain += r.gain[i * r.cols + j] || 0; hours += r.covered[i * r.cols + j]; } });
      return hours > 0 ? gain / hours : NaN;
    }),
  }));
  return (
    <>
      <Controls />
      <section class="card"><h2>문벌 비교</h2>
        <p class="sub"><PeriodStepper scope={scope} /></p>
        <Bars title={`한 사람이 시간당 번 ${metric}`} items={stats.map((s) => ({ name: s.g, value: s.rate, color: color(s.g), note: `${s.people}명` }))} />
        <Table<Stat> rows={stats} rowKey={(s) => s.g} file={`문벌_${metric}`} columns={[
          { key: 'g', title: '문벌', value: (s) => s.g, fixed: true, show: (s) => <button type="button" class="name" title={`${s.g} 명단 보기`} onClick={() => { choose({ guilds: [s.g] }); go('people'); }}>{s.g}</button> },
          { key: 'n', title: '인원', value: (s) => s.people }, { key: 'rate', title: '한 사람 시간당', value: (s) => +s.rate.toFixed(1), show: (s) => num(s.rate) },
          { key: 'gain', title: '모두 더해서', value: (s) => Math.round(s.gain), show: (s) => num(s.gain) }, { key: 'zero', title: '0인 사람', value: (s) => s.zero },
          { key: 'up', title: '▲ 크게 는 사람', value: (s) => s.up }, { key: 'down', title: '▼ 크게 준 사람', value: (s) => s.down },
          { key: 'power', title: '평균 세력치', value: (s) => Math.round(s.power), show: (s) => Math.round(s.power).toLocaleString('ko-KR') },
        ]} />
        <Legend lines={lines} />
        <StepChart title={`${metric} 흐름(한 사람 시간당)`} periods={periods} lines={lines} height={240} labels={(i) => labelOf(periods[i])} />
        <p class="hint">흐름 그래프는 지금 있는 문벌을 기준으로 그려요. 문벌을 옮긴 사람은 옮기기 전 기록도 지금 문벌에 들어가요.</p>
      </section>
    </>
  );
}
