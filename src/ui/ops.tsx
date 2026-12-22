/** 작계: 시간 흐름 막대에서 구간을 눌러 작계로 표시하고, 참여한 사람을 본다. */
import { useMemo, useState } from 'preact/hooks';
import { computeRates, type Kind, makePeriod } from '../core/analysis';
import { applyTag, type OpPerson, participation, type Suggestion, suggestTags } from '../core/events';
import { DAY, dayStart, fmt, fmtDay, fmtSpan, fmtTime, HOUR } from '../core/time';
import { Chips, Empty, PersonName, PickBox, useApp } from './common';
import { Controls } from './controls';
import { NeedFiles } from './people';
import { labelOf } from './scope';
import { Table } from './table';
import { num } from './words';

export function Ops() {
  const { ds, scope } = useApp();
  if (!ds || ds.times.length < 2 || !scope) return <NeedFiles />;
  return (
    <>
      <Controls title="언제의 작계를 볼까요?" unit={false} metric={false} more={false} />
      {!('error' in scope) && <><Marking start={scope.start} end={scope.end} /><Joined start={scope.start} end={scope.end} /></>}
    </>
  );
}

function Marking({ start, end }: { start: number; end: number }) {
  const { ds, state, store, run, toast } = useApp();
  const list = useMemo(() => suggestTags(ds!, state.tags, state.settings.opMin, state.settings.opMax), [ds, state.tags, state.settings]);
  const [picked, setPicked] = useState<[number, number] | null>(null); // 고른 구간의 시작과 끝 시각
  const [name, setName] = useState(''), [days, setDays] = useState(3);
  const shown = list.filter((s) => s.end > start && s.start < end);
  const byDay = new Map<number, Suggestion[]>();
  for (const s of shown) byDay.set(dayStart(s.start), [...(byDay.get(dayStart(s.start)) ?? []), s]);
  const dayList = [...byDay.keys()].sort((a, b) => b - a);
  const maxRate = Math.max(...shown.map((s) => s.rate || 0), 1);
  const guesses = shown.filter((s) => !s.kind && s.suggestion === 'op');
  const inside = (s: Suggestion) => !!picked && s.start >= picked[0] && s.end <= picked[1];
  const press = (s: Suggestion) => {
    if (!picked) setPicked([s.start, s.end]);
    else if (inside(s) && picked[0] === s.start && picked[1] === s.end) setPicked(null);
    else if (inside(s)) setPicked([s.start, s.end]);
    else setPicked([Math.min(picked[0], s.start), Math.max(picked[1], s.end)]);
  };
  const save = (items: [number, number][], kind: Kind, label: string, title = '') => {
    const before = state.tags;
    return run(() => store.changeTags((tags) => items.reduce((all, [a, b]) => applyTag(all, a, b, kind, title), tags))).then((ok) => {
      if (!ok) return;
      setPicked(null);
      setName('');
      toast(label, { action: { label: '되돌리기', run: () => void run(() => store.changeTags((tags) => items.reduce((all, [a, b]) => {
        const clean = applyTag(all, a, b, '');
        return before.filter((t) => t.start < b && t.end > a).reduce((x, t) => applyTag(x, Math.max(t.start, a), Math.min(t.end, b), t.kind, t.name), clean);
      }, tags))) } });
    });
  };
  const count = picked ? list.filter(inside).length : 0;
  return (
    <section class="card"><h2>작계 표시하기 <small>안 해도 괜찮아요</small></h2>
      <p class="sub">칸 하나가 올린 파일과 파일 사이예요. <b>작계였던 칸을 누르세요.</b> 이어진 칸을 하나 더 누르면 사이까지 한 작계로 묶여요. 안쪽 막대가 길수록 전공을 많이 벌었던 때예요.</p>
      {guesses.length > 0 && !picked && (
        <div class="ask-line"><span>작계 같아 보이는 칸이 {guesses.length}개 있어요(점선 테두리).</span>
          <button type="button" onClick={() => save(guesses.map((s) => [s.start, s.end]), 'op', `${guesses.length}칸을 작계로 표시했어요.`)}>모두 작계로 표시</button></div>
      )}
      <div class="days">
        {dayList.slice(0, days).map((d) => (
          <div class="day" key={d}><h3>{fmtDay(d)}</h3>
            <div class="slots">{byDay.get(d)!.map((s) => {
              const minutes = Math.round(s.minutes);
              return (
                <button key={s.start} type="button" class={`slot ${s.kind}${!s.kind && s.suggestion === 'op' ? ' guess' : ''}`} aria-pressed={inside(s)} style={{ flexGrow: Math.min(Math.max(minutes, 45), 240) }}
                  aria-label={`${fmt(s.start)}부터 ${fmtSpan(minutes / 60)}${s.kind === 'op' ? `, 작계 ${s.name}` : s.kind ? ', 작계 사이' : s.suggestion === 'op' ? ', 작계 같아요' : ''}`} onClick={() => press(s)}>
                  <b>{fmtTime(s.start)}</b><span>{fmtSpan(minutes / 60)}</span>
                  <i style={{ width: `${Math.max(((s.rate || 0) / maxRate) * 100, 2)}%` }} />
                  <em>{s.kind === 'op' ? `⚔ ${s.name || '작계'}` : s.kind ? '사이' : s.suggestion === 'op' ? '작계?' : ''}</em>
                </button>
              );
            })}</div></div>
        ))}
      </div>
      {dayList.length > days && <button type="button" onClick={() => setDays(days + 7)}>앞의 날도 보기 ({dayList.length - days}일 더)</button>}
      {picked && (
        <div class="actionbar" role="region" aria-label="고른 구간">
          <p><b>{fmt(picked[0])} ~ {dayStart(picked[0]) === dayStart(picked[1]) ? fmtTime(picked[1]) : fmt(picked[1])}</b> · {fmtSpan((picked[1] - picked[0]) / HOUR)}{count > 1 && ` · ${count}칸을 하나로`}</p>
          <div class="row">
            <input type="text" maxLength={40} placeholder="이름(안 써도 돼요)" aria-label="작계 이름" value={name} onInput={(e) => setName(e.currentTarget.value)} />
            <button type="button" class="primary" onClick={() => save([picked], 'op', '작계로 표시했어요.', name)}>⚔ 작계로 표시</button>
            <button type="button" onClick={() => save([picked], 'between', '작계 사이로 표시했어요.')}>작계 사이</button>
            {list.some((s) => inside(s) && s.kind) && <button type="button" onClick={() => save([picked], '', '표시를 지웠어요.')}>표시 지우기</button>}
            <button type="button" class="quiet" onClick={() => setPicked(null)}>취소</button>
          </div>
        </div>
      )}
    </section>
  );
}

function Joined({ start, end }: { start: number; end: number }) {
  const { ds, state, choice } = useApp();
  const { ops, people } = useMemo(() => participation(ds!, state.tags, start, end), [ds, state.tags, start, end]);
  const [open, setOpen] = useState<number | null>(null), [style, setStyle] = useState('all'), [absent, setAbsent] = useState(false);
  if (!ops.length) return <section class="card"><h2>누가 참여했나요?</h2><Empty>고른 기간에 표시한 작계가 없어요. 위에서 작계였던 칸을 눌러 표시하면 참여한 사람을 보여드려요.</Empty></section>;
  const keep = (g: string) => !choice.guilds.length || choice.guilds.includes(g);
  const chosen = ops.find((o) => o.period.start === open) ?? ops.at(-1)!;
  const period = [makePeriod(chosen.period.start, chosen.period.end)];
  const merit = computeRates(ds!, '전공', period).gain, contrib = computeRates(ds!, '공헌', period).gain;
  const detail = ds!.members.map((m, i) => ({ m, g: ds!.records.get(m)!.filter((r) => r.t <= chosen.period.end).at(-1)?.guild ?? '', merit: merit[i], contrib: contrib[i], joined: merit[i] > 0 || contrib[i] > 0 }))
    .filter((r) => Number.isFinite(r.merit) && Number.isFinite(r.contrib) && keep(r.g));
  type Detail = (typeof detail)[number];
  const styles = [...new Set(people.map((p) => p.style))];
  const pct = (x: number) => (Number.isFinite(x) ? Math.round(x) : null);
  return (
    <>
      <section class="card"><h2>누가 참여했나요?</h2>
        <Chips<number> label="작계" small options={[...ops].reverse().slice(0, 30).map((o) => [o.period.start, `${labelOf(o.period)} · ${o.joined}/${o.people}명`] as const)} value={chosen.period.start} onPick={setOpen} />
        <p class="sub"><b>{detail.length}명 중 {detail.filter((r) => r.joined).length}명</b>이 참여했어요. 전공과 공헌이 모두 0이면 참여하지 않은 것으로 짐작해요.
          {chosen.period.end - chosen.period.start > DAY && ' 하루가 넘는 긴 구간이라 작계 밖의 활동도 섞였을 수 있어요.'}</p>
        <Chips<number> label="누구를 볼까요" small options={[[0, '모두'], [1, `안 온 것 같은 사람 ${detail.filter((r) => !r.joined).length}`]]} value={absent ? 1 : 0} onPick={(v) => setAbsent(!!v)} />
        <Table<Detail> rows={absent ? detail.filter((r) => !r.joined) : detail} rowKey={(r) => r.m} first="merit" limit={15} file="작계_참여" before={(r) => <PickBox name={r.m} />} columns={[
          { key: 'm', title: '이름', value: (r) => r.m, show: (r) => <PersonName name={r.m} />, fixed: true },
          { key: 'merit', title: '번 전공', value: (r) => Math.round(r.merit), show: (r) => num(r.merit) }, { key: 'contrib', title: '번 공헌', value: (r) => Math.round(r.contrib), show: (r) => num(r.contrib) },
          { key: 'j', title: '참여', value: (r) => (r.joined ? '○ 참여' : '✕ 0') }, { key: 'g', title: '문벌', value: (r) => r.g },
        ]} />
      </section>
      <section class="card"><h2>사람마다 참여율</h2>
        <p class="sub">고른 기간의 작계 {ops.length}번을 모아서 봤어요.</p>
        <Chips label="활동 모습" small options={[['all', '모두'] as const, ...styles.map((s) => [s, `${s} ${people.filter((p) => p.style === s).length}`] as const)]} value={style} onPick={setStyle} />
        <Table<OpPerson> rows={people.filter((p) => keep(p.guild) && (style === 'all' || p.style === style))} rowKey={(p) => p.member} first="share" limit={20} file="작계_참여율" before={(p) => <PickBox name={p.member} />} columns={[
          { key: 'm', title: '이름', value: (p) => p.member, show: (p) => <PersonName name={p.member} />, fixed: true }, { key: 'g', title: '문벌', value: (p) => p.guild },
          { key: 'share', title: '참여율(%)', value: (p) => pct(p.opShare), show: (p) => (p.ops ? <>{pct(p.opShare)}% <small>{p.joined}/{p.ops}번</small></> : '-') },
          { key: 'style', title: '활동 모습', value: (p) => p.style },
          { key: 'om', title: '작계 때 시간당 전공', value: (p) => pct(p.opMerit), show: (p) => num(p.opMerit) }, { key: 'oc', title: '작계 때 시간당 공헌', value: (p) => pct(p.opContrib), show: (p) => num(p.opContrib) },
          { key: 'bm', title: '작계 사이 시간당 전공', value: (p) => pct(p.betweenMerit), show: (p) => num(p.betweenMerit) },
        ]} />
        <p class="hint">‘활동 모습’은 작계와 작계 사이를 모두 표시했을 때만 나와요.</p>
      </section>
    </>
  );
}
