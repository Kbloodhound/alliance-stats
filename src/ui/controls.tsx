/** 기간·단위·지표를 고르는 버튼과 시간 흐름 막대. 여러 화면이 함께 쓴다. */
import { useState } from 'preact/hooks';
import { fullHours, latest, median } from '../core/analysis';
import { METRICS, type Metric } from '../core/schema';
import { DAY, fmt, fmtSpan, fromIso, isoDate, isoTime, spanLabel } from '../core/time';
import { Timeline } from './chart';
import { Chips, Empty, useApp } from './common';
import { type Choice, labelOf, rangeNames, rangeOf, type Scope, SENSES, shownRates, sortGuilds, UNITS } from './scope';

export const MetricChips = () => {
  const { choice, choose } = useApp();
  return <Chips<Metric> label="무엇을 볼까요" options={METRICS.map((m) => [m, m] as const)} value={choice.metric} onPick={(metric) => choose({ metric })} />;
};

function Moment({ label, value, onChange }: { label: string; value: number; onChange: (t: number) => void }) {
  const set = (date: string, time: string) => { const t = fromIso(date, time); if (t !== null) onChange(t); };
  return (
    <fieldset class="moment"><legend>{label}</legend>
      <input type="date" aria-label={`${label} 날짜`} value={isoDate(value)} onChange={(e) => set(e.currentTarget.value, isoTime(value))} />
      <input type="time" aria-label={`${label} 시각`} value={isoTime(value)} onChange={(e) => set(isoDate(value), e.currentTarget.value)} />
    </fieldset>
  );
}

function CustomRange() {
  const { ds, choice, choose } = useApp();
  const [mode, setMode] = useState<'calendar' | 'files'>('calendar');
  const [a, setA] = useState(choice.start), [b, setB] = useState(choice.end);
  if (!ds) return null;
  const files = [...ds.times].reverse();
  const pick = (value: number, label: string, set: (t: number) => void) => (
    <label class="field">{label}
      <select value={String(files.includes(value) ? value : '')} onChange={(e) => set(Number(e.currentTarget.value))}>
        {!files.includes(value) && <option value="">파일을 고르세요</option>}
        {files.map((t) => <option key={t} value={String(t)}>{fmt(t)}</option>)}
      </select>
    </label>
  );
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  return (
    <div class="custom">
      <Chips label="고르는 방법" small options={[['calendar', '달력으로'], ['files', '파일 두 개로']] as const} value={mode} onPick={setMode} />
      <div class="row">
        {mode === 'calendar' ? <><Moment label="시작" value={a} onChange={setA} /><Moment label="끝" value={b} onChange={setB} /></>
          : <>{pick(a, '첫 파일', setA)}{pick(b, '마지막 파일', setB)}</>}
        <button type="button" class="primary" disabled={from === to} onClick={() => choose({ range: 'custom', start: from, end: to, target: null })}>이 기간 보기</button>
      </div>
      <p class="hint">자료는 {fmt(ds.start)}부터 {fmt(ds.end)}까지 있어요. 아래 막대를 끌어서 골라도 돼요.</p>
    </div>
  );
}

/** ◀ 12/6 18:00~12/7 18:00 ▶ */
export function PeriodStepper({ scope }: { scope: Scope }) {
  const { choose, season } = useApp();
  const go = (at: number) => choose({ target: scope.shown[at][1].fullStart });
  return (
    <span class="stepper">
      <button type="button" class="icon" aria-label="앞 기간" disabled={scope.at === 0} onClick={() => go(scope.at - 1)}>◀</button>
      <b data-testid="period">{labelOf(scope.view)}{scope.partial[scope.at] && <em> {season.archived ? '일부만 있음' : '아직 진행 중'}</em>}</b>
      <button type="button" class="icon" aria-label="다음 기간" disabled={scope.at === scope.shown.length - 1} onClick={() => go(scope.at + 1)}>▶</button>
    </span>
  );
}

export function Controls({ title = '언제를 볼까요?', metric = true, unit = true, more = true }: { title?: string; metric?: boolean; unit?: boolean; more?: boolean }) {
  const { ds, state, season, choice, choose, scope } = useApp();
  const [custom, setCustom] = useState(choice.range === 'custom');
  if (!ds || !scope) return null;
  const ok = 'error' in scope ? null : scope;
  return (
    <section class="card controls" aria-label={title}>
      <h2>{title}</h2>
      <Chips label="기간" options={rangeNames(season.archived)} value={custom ? 'custom' : choice.range} onPick={(range) => {
        setCustom(range === 'custom');
        if (range !== 'custom') { choose({ range, target: null }); return; }
        const [start, end] = ok ? [ok.start, Math.min(ok.end, ds.end)] : rangeOf(ds, { ...choice, range: '7d' }, state.settings);
        choose({ range, start, end });
      }} />
      {custom && <CustomRange key={`${choice.start}-${choice.end}`} />}
      {unit && (
        <div class="line"><span class="line-name">나눠 보기</span>
          <Chips label="나누는 단위" small options={UNITS} value={ok?.unitKey ?? choice.unit} onPick={(u) => choose({ unit: u, target: null })} />
        </div>
      )}
      {unit && choice.unit === 'custom' && (
        <div class="row custom-unit">
          <input type="number" min={1} max={999} inputMode="numeric" aria-label="몇" value={choice.customN} onChange={(e) => choose({ customN: Math.max(1, Math.round(Number(e.currentTarget.value)) || 1), target: null })} />
          <Chips label="단위" small options={[['hour', '시간씩'], ['day', '일씩']] as const} value={choice.customUnit} onPick={(customUnit) => choose({ customUnit, target: null })} />
        </div>
      )}
      {metric && <div class="line"><span class="line-name">무엇을</span><MetricChips /></div>}
      {state.loadingOlder && <p class="notice" role="status">오래된 자료를 더 받고 있어요…</p>}
      {!ok ? <Empty>{(scope as { error: string }).error}</Empty> : (
        <>
          <Flow scope={ok} steps={unit} />
          {ok.coarse > 0.02 && (
            <p class="notice">이 기간의 {Math.max(1, Math.round(ok.coarse * 100))}%는 파일을 {fmtSpan(fullHours(ok.view))}보다 드물게 올려서, 앞뒤 파일 사이를 똑같이 나눈 값이에요. 그 부분은 믿기 어려워서 판단하지 않아요. 더 길게 나눠 보세요.</p>
          )}
        </>
      )}
      {more && <More />}
    </section>
  );
}

function Flow({ scope, steps }: { scope: Scope; steps: boolean }) {
  const { ds, season, choice, choose } = useApp();
  const r = shownRates(ds!, scope, choice.metric);
  const members = ds!.members.map((m, i) => [i, ds!.records.get(m)!.at(-1)!.guild] as const).filter(([, g]) => !choice.guilds.length || choice.guilds.includes(g));
  const values = scope.shown.map((_, j) => median(members.map(([i]) => r.rate[i * r.cols + j])));
  const estimated = scope.shown.map((_, j) => members.some(([i]) => r.estimated[i * r.cols + j]));
  return (
    <>
      <div class="flow-head"><span>한 사람이 보통 시간당 번 {choice.metric}</span>{steps && <PeriodStepper scope={scope} />}</div>
      <Timeline start={scope.start} end={Math.min(scope.end, Math.max(ds!.end, scope.view.end))} periods={scope.shown.map(([, p]) => p)} values={values} partial={scope.partial} estimated={estimated}
        selected={steps ? scope.at : -1} times={ds!.times} label={(i) => labelOf(scope.shown[i][1])}
        onSelect={(i) => steps && choose({ target: scope.shown[i][1].fullStart })}
        onRange={(start, end) => choose({ range: 'custom', start, end, unit: 'auto', target: null })} />
      <p class="hint">{steps ? '막대를 누르면 그때를 보고, 옆으로 끌면 그만큼만 크게 봐요.' : '옆으로 끌면 그만큼만 봐요.'} 빗금은 {season.archived ? '일부만 자료가 있는' : '아직 다 지나지 않은'} 기간이에요.</p>
    </>
  );
}

function More() {
  const { ds, choice, choose, scope } = useApp();
  const guilds = sortGuilds(latest(ds!).map((r) => r.guild));
  const ok = scope && !('error' in scope) ? scope : null;
  const seed = ok?.compare ?? { start: ds!.start, end: ds!.end };
  return (
    <details class="more">
      <summary>더 자세히 정하기</summary>
      <div class="line"><span class="line-name">문벌</span><GuildChips guilds={guilds} /></div>
      <div class="line"><span class="line-name">찾아내기</span>
        <Chips label="얼마나 많이 찾아낼까요" small options={SENSES} value={choice.sense} onPick={(sense) => choose({ sense })} />
        <span class="hint">‘많이’는 작은 변화도 알려주고, ‘적게’는 아주 큰 변화만 알려줘요.</span></div>
      <div class="line"><span class="line-name">작은 변화는</span>
        <Chips<number> label="작은 변화 무시" small options={[[-1, '자동'], [0, '모두 보기'], [30, '조금 무시'], [100, '많이 무시']]} value={choice.minChange ?? -1} onPick={(v) => choose({ minChange: v < 0 ? null : v })} /></div>
      <div class="line"><span class="line-name">‘평소’는</span>
        <Chips<number> label="평소로 삼을 지난 기록" small options={[[6, '지난 6번'], [12, '지난 12번'], [24, '지난 24번']]} value={choice.history} onPick={(history) => choose({ history })} /></div>
      <div class="line"><span class="line-name">견줘 볼 때</span>
        <Chips<Choice['compare']> label="비교할 기간" small options={[['prev', '바로 앞 기간'], ['week', '지난주 같은 때'], ['custom', '직접 고르기']]} value={choice.compare}
          onPick={(compare) => choose(compare === 'custom' ? { compare, compareStart: choice.compareStart || seed.start, compareEnd: choice.compareEnd || seed.end } : { compare })} /></div>
      {choice.compare === 'custom' && (
        <div class="row"><Moment label="비교 시작" value={choice.compareStart} onChange={(compareStart) => choose({ compareStart })} />
          <Moment label="비교 끝" value={choice.compareEnd} onChange={(compareEnd) => choose({ compareEnd })} /></div>
      )}
      {choice.compare === 'custom' && choice.compareEnd <= choice.compareStart && <p class="notice bad">비교 끝이 시작보다 뒤여야 해요.</p>}
      <div class="line"><span class="line-name">나누는 기준</span>
        <Chips<Choice['align']> label="나누는 기준" small options={[['auto', '자동'], ['midnight', '자정부터'], ['range', '고른 시작 시각부터']]} value={choice.align} onPick={(align) => choose({ align, target: null })} /></div>
      <div class="line"><span class="line-name">작계</span>
        <Chips<number> label="작계 구간 합치기" small options={[[1, '한 작계는 합쳐서'], [0, '파일마다 따로']]} value={choice.mergeOps ? 1 : 0} onPick={(v) => choose({ mergeOps: !!v, target: null })} /></div>
      <div class="line"><span class="line-name">멈춤으로 볼 때</span>
        <Chips<number> label="멈춤 기준" small options={[[12, '12시간'], [24, '하루'], [48, '이틀'], [72, '사흘'], [168, '일주일']]} value={choice.stopHours} onPick={(stopHours) => choose({ stopHours })} /></div>
      <div class="line"><span class="line-name">세력치 변화</span>
        <Chips<number> label="세력치 변화 기준" small options={[[5, '5%부터'], [10, '10%부터'], [20, '20%부터']]} value={choice.powerPct} onPick={(powerPct) => choose({ powerPct })} /></div>
    </details>
  );
}

export function GuildChips({ guilds }: { guilds: string[] }) {
  const { choice, choose } = useApp();
  const toggle = (g: string) => choose({ guilds: choice.guilds.includes(g) ? choice.guilds.filter((x) => x !== g) : [...choice.guilds, g] });
  return (
    <div class="chips small" role="group" aria-label="문벌로 거르기">
      <button type="button" class="chip" aria-pressed={!choice.guilds.length} onClick={() => choose({ guilds: [] })}>모두</button>
      {guilds.map((g) => <button key={g} type="button" class="chip" aria-pressed={choice.guilds.includes(g)} onClick={() => toggle(g)}>{g}</button>)}
    </div>
  );
}

export const spanWords = (scope: Scope): string => {
  const hours = fullHours(scope.view);
  return `${spanLabel(scope.view.start, scope.view.end)} (${hours * 3_600_000 === DAY ? '하루' : fmtSpan(hours)})`;
};
