/** 시즌 마감, 새 시즌 알림, 지난 시즌 목록, 시즌끼리 비교 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { download } from '../core/export';
import {
  cleanName, compareSeasons, compareSet, CURRENT, findLeftover, findReset, type Half, inSeason, NAME_MAX, nextName, observedDays, type Pair, type Season, seasonsOf, type Side,
} from '../core/season';
import { METRICS, type Metric } from '../core/schema';
import { fmt, fmtDay } from '../core/time';
import { makeBackup } from '../data/backup';
import { loadedFrom, snapshotsOf, type State } from '../data/store';
import { Chips, Dialog, Empty, useApp } from './common';
import { type Column, Table } from './table';
import { num } from './words';

const allLoaded = (state: State, s: Season) => loadedFrom(state, s) <= s.after + 1000;

const HIDE = 'alliance-season-no';
const refused = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDE) ?? '[]'); } catch { return []; } };

/** 새 시즌이 시작된 것 같으면 묻는다. 스스로 마감하지는 않는다. */
export function SeasonNotice({ onAct }: { onAct?: () => void }) {
  const { state, store, run, toast, startClose } = useApp();
  const [no, setNo] = useState(refused);
  const found = useMemo(() => {
    const mark = state.marks.at(-1), snaps = snapshotsOf(state, seasonsOf(state.marks).at(-1)!);
    const last = mark && state.files.find((f) => f.t === mark.end && f.on && f.sheet);
    return { mark, leftover: findLeftover(last ? { t: last.t, sheet: last.sheet! } : undefined, snaps), reset: findReset(snaps) };
  }, [state.files, state.marks, state.from]);
  const refuse = (key: string) => { const next = [...no, key]; setNo(next); try { localStorage.setItem(HIDE, JSON.stringify(next)); } catch { /* 이번에만 숨긴다 */ } };
  const { mark, leftover, reset } = found;
  if (mark && leftover) {
    const key = `이어짐 ${mark.end}`;
    if (no.includes(key)) return null;
    return (
      <section class="card ask" data-testid="season-leftover">
        <p>지난 시즌 <b>‘{mark.name}’</b>에 그대로 이어지는 파일이 {leftover.count}개 있어요({fmt(leftover.to)}까지). 총량이 초기화되지 않았어요. 지난 시즌에 넣을까요?</p>
        <div class="row"><button type="button" class="primary" onClick={() => run(() => store.extendSeason(mark.end, leftover.to)).then((ok) => { if (ok) { toast(`‘${mark.name}’에 넣었어요.`); onAct?.(); } })}>네, ‘{mark.name}’에 넣기</button>
          <button type="button" onClick={() => refuse(key)}>아니요, 그대로 두기</button></div>
      </section>
    );
  }
  if (!reset) return null;
  const key = `새 시즌 ${reset.after}`;
  if (no.includes(key)) return null;
  return (
    <section class="card ask" data-testid="season-found">
      <h2>새 시즌이 시작된 것 같아요. 지난 시즌을 보관할까요?</h2>
      <p>{fmt(reset.after)} 자료에서 대부분의 총량이 한꺼번에 크게 줄었어요. 보관하면 지난 시즌과 새 시즌이 섞이지 않아요. 자료는 지워지지 않아요.</p>
      <div class="row"><button type="button" class="primary" onClick={() => { onAct?.(); startClose(); }}>지난 시즌 보관하기</button>
        <button type="button" onClick={() => refuse(key)}>아니요, 같은 시즌이에요</button></div>
    </section>
  );
}

/** 이름과 마지막 파일을 고르고, 무엇이 보관되는지 본 뒤 확정한다. */
export function CloseDialog({ onClose }: { onClose: () => void }) {
  const { state, store, run, toast, pickSeason, go } = useApp();
  // 창을 연 때의 현재 시즌. 그사이 다른 사람이 마감하면 저장소가 물리고 안내한다.
  const [season] = useState(() => seasonsOf(state.marks).at(-1)!);
  const [name, setName] = useState(() => nextName(state.marks)), [picked, setPicked] = useState<number | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const ready = allLoaded(state, season);
  const load = () => { setFailed(false); void run(() => store.ensure(season.after + 1000)).then((ok) => { if (!ok) setFailed(true); }); };
  useEffect(() => { if (!ready) load(); }, []);
  const files = useMemo(() => state.files.filter((f) => f.on && inSeason(season, f.t)), [state.files, season]);
  const reset = useMemo(() => (ready ? findReset(snapshotsOf(state, season)) : null), [ready, state.files]);
  const end = picked !== null && files.some((f) => f.t === picked) ? picked : reset?.before ?? files.at(-1)?.t;
  const title = '시즌 마감하기';
  if (!ready) {
    return <Dialog title={title} onClose={onClose}>{failed || !state.online ? <><p class="notice bad">이 시즌의 자료를 모두 받아야 마감할 수 있어요. 인터넷 연결을 확인해 주세요.</p><div class="row end"><button type="button" onClick={load}>다시 해 보기</button></div></> : <p role="status">이 시즌의 자료를 모두 세고 있어요…</p>}</Dialog>;
  }
  if (end === undefined) return <Dialog title={title} onClose={onClose}><Empty>현재 시즌에 올린 자료가 없어서 마감할 것이 없어요.</Empty></Dialog>;
  const kept = files.filter((f) => f.t <= end), rest = files.length - kept.length;
  const same = state.marks.some((m) => m.name === cleanName(name));
  const save = async () => {
    setBusy(true);
    const label = cleanName(name) || nextName(state.marks);
    if (await run(() => store.closeSeason(season.after, end, label))) {
      pickSeason(null);
      go('home');
      toast(`‘${label}’ 자료 ${kept.length}개를 보관했어요.`, { action: { label: '마감 취소', run: () => void run(() => store.reopenSeason(end)) } });
    }
    onClose();
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <p class="sub">지금까지의 자료를 지난 시즌으로 묶고, 새 시즌을 빈 화면에서 시작해요.</p>
      <label class="field">시즌 이름<input type="text" maxLength={NAME_MAX} value={name} placeholder={nextName(state.marks)} onInput={(e) => setName(e.currentTarget.value)} /></label>
      {same && <p class="notice bad">같은 이름의 시즌이 이미 있어요. 다른 이름을 써 주세요.</p>}
      <label class="field">이 시즌의 마지막 파일
        <select value={String(end)} onChange={(e) => setPicked(Number(e.currentTarget.value))}>
          {[...files].reverse().map((f) => <option key={f.id} value={String(f.t)}>{fmt(f.t)} · {f.people}명{f.t === reset?.before ? ' (초기화 바로 앞)' : ''}</option>)}
        </select></label>
      <div class="ask" data-testid="season-summary">
        <p class="big-line">📦 파일 <b>{kept.length}개</b>, 기간 <b>{fmt(kept[0].t)} ~ {fmt(end)}</b> 가 보관됩니다. <b>지워지지 않습니다.</b></p>
        <p>{rest > 0 ? `그 뒤의 파일 ${rest}개는 새 시즌에 남아요.` : '새 시즌은 자료가 없는 상태로 시작해요.'} 잘못 눌러도 ‘자료 관리’에서 마감을 취소할 수 있어요.</p>
      </div>
      <div class="row end"><button type="button" onClick={onClose}>그만두기</button><button type="button" class="primary" disabled={busy || same} onClick={() => void save()}>{busy ? '보관하는 중…' : '이대로 보관하기'}</button></div>
    </Dialog>
  );
}

/** 자료 관리 안의 시즌 부분 */
export function Seasons() {
  const { state, store, ask, run, toast, pickSeason, go, startClose } = useApp();
  const [renaming, setRenaming] = useState<number | null>(null), [busy, setBusy] = useState<[number, string] | null>(null), [compare, setCompare] = useState(false);
  const seasons = seasonsOf(state.marks), now = seasons.at(-1)!, past = seasons.slice(0, -1).reverse();
  const bundle = async (s: Season) => {
    setBusy([s.until, '모으는 중…']);
    await run(async () => download(`동맹통계_${s.name.replace(/[\\/:*?"<>|]/g, '_')}.zip`, await makeBackup(store, (a, b) => setBusy([s.until, `${b}개 중 ${a}개`]), s), 'application/zip'));
    setBusy(null);
  };
  const Bundle = ({ s }: { s: Season }) => <button type="button" class="quiet" disabled={!!busy} aria-label={`${s.name} 한 묶음으로 받기`} onClick={() => void bundle(s)}>{busy?.[0] === s.until ? busy[1] : '한 묶음으로 받기'}</button>;
  return (
    <>
      <p class="sub">게임의 시즌이 끝나면 눌러 주세요. 지금까지의 자료를 묶어 보관하고, 새 시즌과 섞이지 않게 해요. 자료는 지워지지 않아요.</p>
      <div class="row"><button type="button" class="primary" onClick={startClose}>📦 시즌 마감하기</button><Bundle s={now} /></div>
      <h3>지난 시즌</h3>
      {!past.length ? <Empty>아직 마감한 시즌이 없어요.</Empty> : (
        <ul class="files">{past.map((s, i) => (
          <li key={s.until}><span><b>{s.name}</b><small>{fmt(s.until)} 자료까지</small></span>
            <span class="acts"><button type="button" aria-label={`${s.name} 보기`} onClick={() => { pickSeason(s.until); go('home'); }}>보기</button>
              <button type="button" class="quiet" aria-label={`${s.name} 이름 바꾸기`} onClick={() => setRenaming(s.until)}>이름 바꾸기</button><Bundle s={s} />
              {i === 0 && <button type="button" class="quiet" aria-label={`${s.name} 마감 취소`} onClick={async () => {
                if (await ask({ title: `‘${s.name}’의 마감을 취소할까요?`, body: '현재 시즌과 다시 합쳐져요. 자료는 지워지지 않고, 언제든 다시 마감할 수 있어요.', yes: '마감 취소하기' })
                  && await run(() => store.reopenSeason(s.until))) { pickSeason(null); toast(`‘${s.name}’의 마감을 취소했어요.`); }
              }}>마감 취소</button>}</span></li>
        ))}</ul>
      )}
      {past.length > 1 && <p class="hint">마감 취소는 가장 최근 시즌부터 하나씩 할 수 있어요.</p>}
      {past.length > 0 && <details class="more"><summary>시즌끼리 비교하기</summary><p class="sub">사람마다 지난 시즌보다 늘었는지 줄었는지 봐요. 두 시즌의 자료를 모두 받아서 조금 걸릴 수 있어요.</p><button type="button" onClick={() => setCompare(true)}>비교 창 열기</button></details>}
      {renaming !== null && <Rename end={renaming} onClose={() => setRenaming(null)} />}
      {compare && <CompareDialog onClose={() => setCompare(false)} />}
    </>
  );
}

function Rename({ end, onClose }: { end: number; onClose: () => void }) {
  const { state, store, run, toast } = useApp();
  const old = state.marks.find((m) => m.end === end)?.name ?? '', [name, setName] = useState(old);
  const next = cleanName(name), same = state.marks.some((m) => m.end !== end && m.name === next);
  return (
    <Dialog title="시즌 이름 바꾸기" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => store.renameSeason(end, next)).then((ok) => { if (ok) toast(`‘${next}’(으)로 바꿨어요.`); onClose(); }); }}>
        <label class="field">새 이름<input type="text" maxLength={NAME_MAX} value={name} onInput={(e) => setName(e.currentTarget.value)} /></label>
        {same && <p class="notice bad">같은 이름의 시즌이 이미 있어요. 다른 이름을 써 주세요.</p>}
        <button type="submit" class="primary" disabled={!next || same || next === old}>바꾸기</button>
      </form>
    </Dialog>
  );
}

const days = (d: number) => `${+d.toFixed(1)}일`;
type Who = Pair['where'];

function CompareDialog({ onClose }: { onClose: () => void }) {
  const { state, store, run } = useApp();
  const seasons = seasonsOf(state.marks), key = (s: Season) => String(s.until);
  const [pick, setPick] = useState<[string, string]>(() => {
    const fresh = snapshotsOf(state, seasons.at(-1)!).length > 1 || seasons.length < 3;
    return [key(seasons.at(fresh ? -2 : -3)!), key(seasons.at(fresh ? -1 : -2)!)];
  });
  const [metric, setMetric] = useState<Metric>('공헌'), [mode, setMode] = useState<'same' | 'whole' | null>(null), [who, setWho] = useState<Who>('both');
  // 무엇을 먼저 고르든 앞선 시즌을 기준으로 삼는다.
  const chosen = seasons.filter((s) => pick.includes(key(s))), old = chosen[0], now = chosen[1];
  const ready = !!now && allLoaded(state, old) && allLoaded(state, now);
  useEffect(() => {
    if (now && !ready) void run(async () => { for (const s of [old, now]) await store.ensure(s.after + 1000, s.until + 1000); });
  }, [pick.join(), state.online]);
  const sets = useMemo(() => (ready ? [old, now].map((s) => compareSet(snapshotsOf(state, s), state.links)) : null), [ready, pick.join(), state.files, state.links, state.marks]);
  const [a, b] = sets ?? [], enough = !!a && !!b && a.times.length > 1 && b.times.length > 1;
  const shown = mode ?? (now?.archived ? 'whole' : 'same');
  const span = enough ? Math.min(observedDays(a), observedDays(b)) : 0;
  const result = useMemo(() => (enough ? compareSeasons(a, b, metric, shown === 'same' ? span : Infinity) : null), [sets, metric, shown]);
  const choose = (label: string, i: 0 | 1) => (
    <label class="field">{label}<select value={pick[i]} onChange={(e) => { const v = e.currentTarget.value; setPick(i ? [pick[0], v] : [v, pick[1]]); setMode(null); }}>{seasons.map((s) => <option key={key(s)} value={key(s)}>{s.name}</option>)}</select></label>
  );
  return (
    <Dialog title="시즌끼리 비교" onClose={onClose} wide>
      <div class="row">{choose('이 시즌과', 0)}{choose('이 시즌을 비교', 1)}</div>
      {!now ? <Empty>서로 다른 시즌 두 개를 골라 주세요.</Empty>
        : !ready ? <p role="status">{state.online ? '두 시즌의 자료를 받고 있어요…' : '인터넷에 연결되면 자료를 받아서 비교해 드려요.'}</p>
          : !result ? <Empty>두 시즌 모두 파일이 2개 이상 있어야 비교할 수 있어요.</Empty> : (
            <>
              <div class="line"><span class="line-name">무엇을</span><Chips<Metric> label="비교할 값" small options={METRICS.slice(0, 2).map((m) => [m, m] as const)} value={metric} onPick={setMetric} /></div>
              <div class="line"><span class="line-name">얼마 동안</span><Chips<'same' | 'whole'> label="비교할 길이" small options={[['same', '같은 일수까지'], ['whole', '시즌 전체']]} value={shown} onPick={setMode} /></div>
              <p class="sub" data-testid="compare-span">{shown === 'same' ? <>두 시즌 모두 첫 파일부터 <b>{days(span)}</b>까지만 견줬어요.</> : <>‘{old.name}’ <b>{days(result.old.days)}</b>, ‘{now.name}’ <b>{days(result.now.days)}</b> 동안의 자료예요. 길이가 다르니 하루 평균으로 견줘 보세요.</>}</p>
              {[[old, result.old, a!.start], [now, result.now, b!.start]].map(([s, side, start]) => <Doubt key={key(s as Season)} season={s as Season} side={side as Side} start={start as number} />)}
              {shown === 'whole' && !now.archived && <p class="notice">‘{CURRENT}’은 아직 진행 중이라 번 양이 더 늘어날 거예요.</p>}
              <Pairs pairs={result.pairs} old={old.name} now={now.name} metric={metric} who={who} setWho={setWho} />
              <p class="hint">사람은 닉네임으로 짝지어요. 닉네임을 바꾼 사람은 이어지지 않아서 ‘새로 온 사람’과 ‘이번 시즌에 없음’에 따로 나와요. 번 양은 올린 파일 사이에서 늘어난 만큼이라 게임 화면의 총량과 다를 수 있어요.</p>
            </>
          )}
    </Dialog>
  );
}

/** 값을 그대로 믿기 어려운 까닭 */
function Doubt({ season, side, start }: { season: Season; side: Side; start: number }) {
  return (
    <>
      {side.late > 1 && <p class="notice">‘{season.name}’은 첫 파일({fmtDay(start)}) 전에 이미 {Math.round(side.late)}일치쯤 쌓여 있었어요. 그 앞에 번 것은 빠져 있어서 <b>값이 불완전해요</b>.</p>}
      {side.days < 3 && <p class="notice">‘{season.name}’은 본 기간이 {days(side.days)}뿐이라 <b>아직 정확하지 않아요</b>. 참고만 하세요.</p>}
    </>
  );
}

function Pairs({ pairs, old, now, metric, who, setWho }: { pairs: Pair[]; old: string; now: string; metric: Metric; who: Who; setWho: (w: Who) => void }) {
  const count = (w: Who) => pairs.filter((p) => p.where === w).length;
  const whole = (x?: number) => (Number.isFinite(x) ? Math.round(x!) : null), show = (x?: number) => (Number.isFinite(x) ? num(x!) : <small>기록 없음</small>);
  const pct = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const half = (name: string, get: (p: Pair) => Half | undefined): Column<Pair>[] => [
    { key: `${name}g`, title: `${name} 번 ${metric}`, value: (p) => whole(get(p)?.gain), show: (p) => show(get(p)?.gain) },
    { key: `${name}d`, title: `${name} 하루 평균`, value: (p) => whole(get(p)?.daily), show: (p) => show(get(p)?.daily) },
  ];
  const total = (name: string, get: (p: Pair) => Half | undefined): Column<Pair> => ({ key: `${name}t`, title: `${name} 마지막 총량`, value: (p) => whole(get(p)?.total), show: (p) => show(get(p)?.total) });
  const columns: Column<Pair>[] = [
    { key: 'name', title: '이름', value: (p) => p.member, show: (p) => <b>{p.member}</b>, fixed: true },
    ...(who === 'both' ? [
      { key: 'diff', title: '하루 평균 증감', value: (p: Pair) => whole(p.diff), show: (p: Pair) => (Number.isFinite(p.diff) ? <span class={`badge ${p.diff > 0 ? 'up' : p.diff < 0 ? 'down' : 'mute'}`}>{p.diff > 0 ? '▲ +' : p.diff < 0 ? '▼ -' : ''}{num(Math.abs(p.diff))}</span> : '비교 불가') },
      { key: 'pct', title: '증감률(%)', value: (p: Pair) => whole(p.pct), show: (p: Pair) => (Number.isFinite(p.pct) ? `${p.pct > 0 ? '+' : ''}${pct.format(p.pct)}%` : '-') },
    ] : []),
    ...(who !== 'new' ? half(old, (p) => p.old) : []), ...(who !== 'gone' ? half(now, (p) => p.now) : []),
    { key: 'note', title: '참고', noSort: true, value: (p) => [p.old?.short && `${old} 일부만`, p.now?.short && `${now} 일부만`].filter(Boolean).join(' · ') },
    { key: 'guild', title: '문벌', value: (p) => p.guild },
    ...(who !== 'new' ? [total(old, (p) => p.old)] : []), ...(who !== 'gone' ? [total(now, (p) => p.now)] : []),
  ];
  const rows = pairs.filter((p) => p.where === who);
  return (
    <>
      <Chips<Who> label="누구를 볼까요" small options={[['both', `두 시즌 모두 있는 사람 ${count('both')}`], ['new', `새로 온 사람 ${count('new')}`], ['gone', `이번 시즌에 없음 ${count('gone')}`]]} value={who} onPick={setWho} />
      {rows.length ? <Table<Pair> key={`${who}${metric}${old}${now}`} rows={rows} rowKey={(p) => p.member} first={who === 'both' ? 'diff' : `${who === 'new' ? now : old}d`} limit={30} file={`시즌비교_${metric}`} columns={columns} /> : <Empty>해당하는 사람이 없어요.</Empty>}
    </>
  );
}
