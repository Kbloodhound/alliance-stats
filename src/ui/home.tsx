/** 첫 화면: 올리기와, 지금 챙겨볼 사람 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { type Dataset, fullHours, latest, value } from '../core/analysis';
import { checkWeekReset, currentIdle, type EventType, findEvents, type GameEvent, renameCandidates } from '../core/events';
import { METRICS, type Metric, weekCol } from '../core/schema';
import { fmt, HOUR, nowKst } from '../core/time';
import { Chips, Empty, PersonName, PickBox, UploadButton, useApp } from './common';
import { Controls, MetricChips, PeriodStepper } from './controls';
import { SeasonNotice } from './season';
import { judgeView, type PersonRow, type Result, type Scope } from './scope';
import { Table } from './table';
import { ago, basisText, compared, noteText, num, signed, stopped, verdictWords } from './words';

export function Home() {
  const { ds, state, season, files } = useApp();
  const used = files.filter((f) => f.on), last = used.at(-1), previous = state.marks.at(-1);
  if (season.archived) {
    return (
      <>
        <section class="card">
          {last ? <><h2>‘{season.name}’의 마지막 자료 <b>{fmt(last.t)}</b></h2><p class="sub">{last.people}명 · 자료 {used.length}개 · 보관 중이라 지워지지 않아요.</p></> : <><h2>‘{season.name}’에는 아직 자료가 없어요</h2><p class="sub">이 시즌의 파일이나 묶음 파일을 올리면 여기에 들어와요.</p></>}
        </section>
        {ds && ds.times.length >= 2 && <><Watch /><Controls title="다른 때를 볼까요?" metric={false} /><News ds={ds} /></>}
        {ds && ds.times.length < 2 && <section class="card"><p>이 시즌에는 파일이 하나뿐이라 얼마나 늘었는지는 알 수 없어요.</p><Zero ds={ds} /></section>}
      </>
    );
  }
  return (
    <>
      <section class={`card upload${ds ? '' : ' first'}`}>
        <div>
          {last ? <><h2>가장 최근 자료 <b>{fmt(last.t)}</b></h2><p>{last.people}명 · {ago((nowKst() - last.t) / HOUR)} · 모두 {used.length}개</p></>
            : previous ? <><h2>새 시즌의 첫 파일을 올려 주세요</h2><p>‘{previous.name}’은(는) 잘 보관했어요. 위의 ‘시즌 고르기’에서 언제든 볼 수 있어요.</p></>
            : <><h2>게임에서 받은 CSV 파일을 올려 주세요</h2><p>올리면 바로 분석이 시작돼요. 여러 개를 한 번에 올려도 돼요.</p></>}
        </div>
        <div class="upload-act"><UploadButton big /><span class="hint drop-hint">또는 파일을 이 화면 아무 데나 끌어다 놓으세요</span></div>
      </section>
      <SeasonNotice />
      {ds && <Notices ds={ds} />}
      {ds && (ds.times.length < 2 ? <OneFile ds={ds} /> : <><Watch /><Controls title="다른 때를 볼까요?" metric={false} /><News ds={ds} /></>)}
    </>
  );
}

function OneFile({ ds }: { ds: Dataset }) {
  return (
    <section class="card">
      <h2>파일을 하나만 더 올려 주세요</h2>
      <p>두 파일 사이에 얼마나 늘었는지 계산해요. 지금은 한 파일로 알 수 있는 것만 보여드려요. 대여섯 개가 쌓이면 갑자기 늘거나 준 사람도 찾아드려요.</p>
      <Zero ds={ds} />
    </section>
  );
}

/** 이번 주 값이 0인 사람 */
function Zero({ ds }: { ds: Dataset }) {
  const { season } = useApp();
  const [metric, setMetric] = useState<Metric>('전공');
  const all = latest(ds), rows = all.filter((r) => value(r, weekCol(metric)) === 0);
  return (
    <>
      <h3>{season.archived ? '마지막 주에 0이었던 사람' : '이번 주에 아직 0인 사람'}</h3>
      <Chips<Metric> label="무엇이 0인지" small options={METRICS.map((m) => [m, `${m} ${all.filter((r) => value(r, weekCol(m)) === 0).length}명`] as const)} value={metric} onPick={setMetric} />
      <p class="names">{rows.length ? rows.map((r) => <PersonName key={r.member} name={r.member} note={r.guild} />) : '아무도 없어요.'}</p>
    </>
  );
}

function Watch() {
  const { ds, season, scope, choice } = useApp(), title = season.archived ? '시즌 끝 무렵 눈에 띈 사람' : '지금 챙겨볼 사람';
  if (!scope || 'error' in scope) return <section class="card"><h2>{title}</h2><Empty>{scope?.error}</Empty></section>;
  const result = judgeView(ds!, scope, choice.metric);
  const keep = (guild: string) => !choice.guilds.length || choice.guilds.includes(guild);
  const idle = currentIdle(ds!, choice.stopHours).filter((r) => keep(r.guild));
  const stoppedNow = new Set(idle.map((r) => r.member));
  const rows = result.rows.filter((r) => keep(r.guild));
  const strong = (v: string) => rows.filter((r) => r.verdict === v && !(v === 'drop' && stoppedNow.has(r.member))).sort((a, b) => Math.abs(b.zSelf) - Math.abs(a.zSelf));
  const up = strong('surge'), down = strong('drop'), stop = idle.filter((r) => r.activeBefore), never = idle.filter((r) => !r.activeBefore);
  const weak = rows.filter((r) => ['relUp', 'relDown'].includes(r.verdict)), all = rows.filter((r) => ['allUp', 'allDown'].includes(r.verdict));
  const silent = rows.length > 0 && rows.every((r) => r.verdict === 'lack' || r.verdict === 'partial');
  const reasonRow = rows.find((r) => r.note);
  return (
    <section class="card watch" aria-label={title}>
      <div class="watch-head"><h2>{title}</h2><MetricChips /></div>
      <p class="sub"><PeriodStepper scope={scope} /> 동안 번 <b>{choice.metric}</b>을 각자의 평소와 견줬어요.
        {Number.isFinite(result.allyChange) && <> 동맹 전체는 평소보다 <b>{signed(result.allyChange)}</b>.</>}</p>
      {silent && <p class="notice">{reasonRow && noteText(reasonRow, scope.params.minHistory)}</p>}
      <div class="groups">
        <Group tone="down" icon="▼" title="크게 줄었어요" rows={down} result={result} scope={scope} silent={silent} />
        <Group tone="up" icon="▲" title="크게 늘었어요" rows={up} result={result} scope={scope} silent={silent} />
        <div class="group stop">
          <h3><span aria-hidden="true">⏸</span> 멈췄어요 <b>{stop.length}명</b></h3>
          <More items={stop} render={(r) => (
            <li key={r.member}><PickBox name={r.member} /><div><PersonName name={r.member} note={r.guild} /><p>{stopped(r.hours)}</p>
              <details><summary>왜 이렇게 나왔나요?</summary><p>{fmt(r.start)} 자료부터 최신 자료까지 공헌·전공·협공·기부 총량이 모두 그대로예요.</p></details></div></li>
          )} />
        </div>
      </div>
      {weak.length + all.length + never.length > 0 && (
        <details class="more"><summary>조금 눈에 띄는 사람 {weak.length + all.length + never.length}명 더 보기</summary>
          {weak.length > 0 && <><h3>다른 사람들과는 크게 달랐던 사람 {weak.length}명</h3><ul class="people">{weak.map((r) => <Person key={r.member} row={r} result={result} scope={scope} />)}</ul></>}
          {all.length > 0 && <><h3>다른 사람들도 함께 변한 경우 {all.length}명</h3><ul class="people">{all.slice(0, 60).map((r) => <Person key={r.member} row={r} result={result} scope={scope} />)}</ul></>}
          {never.length > 0 && <><h3>자료에서 한 번도 움직인 적 없는 사람 {never.length}명</h3><p class="names">{never.map((r) => <PersonName key={r.member} name={r.member} note={r.guild} />)}</p></>}
        </details>
      )}
    </section>
  );
}

function More<T>({ items, render, size = 5 }: { items: T[]; render: (item: T) => ComponentChildren; size?: number }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <Empty>해당하는 사람이 없어요.</Empty>;
  return <><ul class="people">{(all ? items : items.slice(0, size)).map(render)}</ul>{items.length > size && <button type="button" class="quiet" onClick={() => setAll(!all)}>{all ? '접기' : `${items.length - size}명 더 보기`}</button>}</>;
}

function Group({ tone, icon, title, rows, result, scope, silent }: { tone: string; icon: string; title: string; rows: PersonRow[]; result: Result; scope: Scope; silent: boolean }) {
  return (
    <div class={`group ${tone}`} data-testid={`group-${tone}`}>
      <h3><span aria-hidden="true">{icon}</span> {title}{!silent && <> <b>{rows.length}명</b></>}</h3>
      {silent ? <Empty>아직 몰라요.</Empty> : <More items={rows} render={(r) => <Person key={r.member} row={r} result={result} scope={scope} />} />}
    </div>
  );
}

function Person({ row, result, scope }: { row: PersonRow; result: Result; scope: Scope }) {
  return (
    <li><PickBox name={row.member} /><div><PersonName name={row.member} note={row.guild} /><p>{compared(row.rate, row.usual)}</p>
      <details><summary>왜 이렇게 나왔나요?</summary><Why row={row} result={result} scope={scope} /></details></div></li>
  );
}

/** 판정의 숫자 근거. 눌렀을 때만 보인다. */
export function Why({ row, result, scope }: { row: PersonRow; result: Result; scope: Scope }) {
  const { season } = useApp(), VERDICT = verdictWords(season.archived);
  const times = (z: number) => `${Math.abs(z).toFixed(1)}배`;
  return (
    <ul class="why">
      <li><b>{VERDICT[row.verdict].icon} {VERDICT[row.verdict].short}</b> — {VERDICT[row.verdict].long}</li>
      <li>이번: 시간당 {num(row.rate)} (모두 {num(row.gain)})</li>
      {Number.isFinite(row.usual) && <li>평소: 시간당 {num(row.usual)} · {basisText(result.basis, fullHours(scope.view))}</li>}
      {Number.isFinite(result.allyChange) && <li>같은 때 동맹 전체는 평소보다 {signed(result.allyChange)}.</li>}
      {Number.isFinite(row.zSelf) && Number.isFinite(row.zAlly) && (
        <li>평소 오르내리던 폭의 {times(row.zSelf)}만큼, 다른 사람들과의 차이로는 {times(row.zAlly)}만큼 벗어났어요. 둘 다 {scope.params.z}배 이상이고 변한 양도 충분해야 ‘크게’라고 알려드려요.</li>
      )}
      {row.note && <li>{noteText(row, scope.params.minHistory)}</li>}
      {row.estimated && <li>기간의 시작이나 끝에 올린 파일이 없어서, 앞뒤 파일 사이를 고르게 나눈 <b>추정값</b>이에요.</li>}
    </ul>
  );
}

const NEWS: [EventType[], string][] = [
  [['신규', '복귀'], '새로 왔거나 돌아온 사람'], [['이탈'], '떠난 사람'], [['활동 재개'], '다시 움직인 사람'], [['문벌 변경'], '문벌을 옮긴 사람'], [['세력치 급변'], '세력치가 크게 변한 사람'],
  [['누적값 감소', '시즌 초기화 의심'], '이상한 자료'], [['활동 중단'], '멈춘 사람'],
];

function News({ ds }: { ds: Dataset }) {
  const { season, scope, choice } = useApp();
  const events = useMemo(() => findEvents(ds, { stopHours: choice.stopHours, powerPct: choice.powerPct }), [ds, choice.stopHours, choice.powerPct]);
  const [open, setOpen] = useState<string | null>(null);
  if (!scope || 'error' in scope) return null;
  const mine = events.filter((e) => e.t >= scope.start && e.t <= scope.end && (!choice.guilds.length || !e.member || choice.guilds.includes(e.guild)));
  const groups = NEWS.map(([types, title]) => [title, mine.filter((e) => types.includes(e.type))] as const).filter(([, l]) => l.length);
  const shown = groups.find(([t]) => t === open)?.[1] ?? [];
  return (
    <section class="card"><h2>그동안 있었던 일</h2>
      {!groups.length ? <Empty>고른 기간에는 특별한 일이 없었어요.</Empty>
        : <Chips label="소식 종류" options={groups.map(([t, l]) => [t, `${t} ${new Set(l.map((e) => e.member)).size}`] as const)} value={open} onPick={(t) => setOpen(t === open ? null : t)} />}
      {shown.length > 0 && <EventTable events={shown} file={`소식_${open}`} key={open} />}
      <details class="more"><summary>{season.archived ? '마지막 주에 0이었던' : '이번 주에 아직 0인'} 사람 보기</summary><Zero ds={ds} /></details>
    </section>
  );
}

export const EventTable = ({ events, file, person = true }: { events: GameEvent[]; file: string; person?: boolean }) => (
  <Table<GameEvent> file={file} rows={events} rowKey={(e) => `${e.t}${e.member}${e.type}${e.detail}`} columns={[
    { key: 't', title: '언제', value: (e) => fmt(e.t), noSort: true },
    ...(person ? [{ key: 'm', title: '이름', value: (e: GameEvent) => e.member || '동맹 전체', show: (e: GameEvent) => (e.member ? <PersonName name={e.member} /> : '동맹 전체'), fixed: true }] : []),
    { key: 'g', title: '문벌', value: (e) => e.guild }, { key: 'k', title: '무슨 일', value: (e) => e.type }, { key: 'd', title: '내용', value: (e) => e.detail, wide: true, noSort: true },
  ]} />
);

const HIDE = 'alliance-not-same';
const hidden = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDE) ?? '[]'); } catch { return []; } };

function Notices({ ds }: { ds: Dataset }) {
  const { state, files, store, run, toast, go } = useApp();
  const [skip, setSkip] = useState(hidden);
  const candidates = useMemo(() => renameCandidates(ds), [ds]);
  const wrong = useMemo(() => checkWeekReset(ds, state.settings.resetDay, state.settings.resetHour).filter((r) => !r.matches), [ds, state.settings]);
  const key = (c: { oldName: string; newName: string }) => `${c.oldName}\n${c.newName}`;
  const list = candidates.filter((c) => !skip.includes(key(c))).slice(0, 3);
  const broken = files.filter((f) => f.on && f.broken);
  return (
    <>
      {list.map((c) => (
        <section class="card ask" key={key(c)} data-testid="rename">
          <p><b>{c.oldName}</b> 님이 이름을 <b>{c.newName}</b>(으)로 바꾼 것 같아요. 총량이 그대로 이어져요. 같은 사람인가요?</p>
          <div class="row">
            <button type="button" class="primary" onClick={() => run(() => store.changeLinks((l) => [...l.filter((x) => !(x.oldName === c.oldName && x.at === c.at)), { oldName: c.oldName, newName: c.newName, at: c.at }]))
              .then((ok) => ok && toast(`${c.oldName} → ${c.newName} 기록을 이었어요.`))}>네, 같은 사람이에요</button>
            <button type="button" onClick={() => { const next = [...skip, key(c)]; setSkip(next); try { localStorage.setItem(HIDE, JSON.stringify(next)); } catch { /* 이번에만 숨긴다 */ } }}>아니요, 다른 사람이에요</button>
          </div>
        </section>
      ))}
      {wrong.length > 0 && (
        <p class="notice">‘이번 주’ 값이 {fmt(wrong.at(-1)!.start)}와 {fmt(wrong.at(-1)!.end)} 사이에 초기화됐는데, 설정된 초기화 시각과 달라요. <button type="button" class="link" onClick={() => go('manage', 'settings')}>설정 고치기</button></p>
      )}
      {ds.linkConflicts.length > 0 && <p class="notice">같은 때에 두 이름이 함께 있어서 이름 연결을 쓰지 않았어요: {ds.linkConflicts.join(', ')}. <button type="button" class="link" onClick={() => go('manage', 'names')}>확인하기</button></p>}
      {broken.length > 0 && <p class="notice bad">읽을 수 없는 자료가 {broken.length}개 있어서 뺐어요. <button type="button" class="link" onClick={() => go('manage', 'files')}>확인하기</button></p>}
    </>
  );
}
