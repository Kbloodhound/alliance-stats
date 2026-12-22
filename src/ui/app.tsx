import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { buildDataset } from '../core/analysis';
import { simulateSeasons } from '../core/demo';
import { inSeason, seasonsOf } from '../core/season';
import { DAY, fmt, fmtDay, nowKst } from '../core/time';
import { FirestoreStore } from '../data/firestore';
import { MemoryStore } from '../data/memory';
import { loadedFrom, PROBLEM_TEXT, type Problem, snapshotsOf, type State, type Store, StoreError } from '../data/store';
import { firebaseConfig } from '../firebase-config';
import { type AppContext, type Ask, Context, Dialog, MAX_PICK, type Tab, type ToastItem } from './common';
import { Guilds } from './guilds';
import { Home } from './home';
import { Manage } from './manage';
import { MemberDialog } from './member';
import { Ops } from './ops';
import { People } from './people';
import { configured, hasSavedRoom, keyFrom, openKey, readEntry, rememberRoom } from './room';
import { type Choice, FIRST_CHOICE, resolveScope } from './scope';
import { CloseDialog } from './season';
import { Setup } from './setup';
import { UploadDialog } from './upload';
import '../style.css';

declare const __EMULATOR__: string;

const TABS: [Tab, string, string][] = [['home', '🏠', '홈'], ['people', '👥', '전체 명단'], ['ops', '⚔', '작계'], ['guilds', '🚩', '문벌'], ['manage', '📁', '자료 관리']];

/** 지난 시즌을 고르면 마지막 45일치부터 받고, 더 앞은 필요할 때 받는다. */
const RECENT = 45 * DAY;

/** 여러 파일이 잇달아 들어올 때 매번 다시 계산하지 않도록 잠깐 모았다가 반영한다. */
function useStore(store: Store): State {
  const [state, setState] = useState(store.state);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, last = 0;
    const stop = store.subscribe(() => {
      clearTimeout(timer);
      const flush = () => { last = Date.now(); setState(store.state); };
      if (Date.now() - last > 600) flush();
      else timer = setTimeout(flush, 120);
    });
    setState(store.state);
    void store.start();
    return () => { stop(); clearTimeout(timer); };
  }, [store]);
  return state;
}

function App({ store }: { store: Store }) {
  const state = useStore(store);
  const [tab, setTab] = useState<{ tab: Tab; section?: string }>({ tab: 'home' });
  const [choice, setChoice] = useState<Choice>(FIRST_CHOICE);
  const [picked, setPicked] = useState<string[]>([]), [opened, setOpened] = useState<string[] | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]), [uploads, setUploads] = useState<{ id: number; files: File[] } | null>(null);
  const [question, setQuestion] = useState<(Ask & { answer: (yes: boolean) => void }) | null>(null);
  const next = useRef(1);
  const [seasonEnd, setSeasonEnd] = useState<number | null>(null), [closing, setClosing] = useState(false);
  const seasons = useMemo(() => seasonsOf(state.marks), [state.marks]);
  // 보던 시즌의 마감이 취소되면 현재 시즌으로 돌아온다.
  const season = seasons.find((s) => s.until === seasonEnd) ?? seasons.at(-1)!;
  const from = loadedFrom(state, season);
  const files = useMemo(() => state.files.filter((f) => inSeason(season, f.t)), [state.files, season]);
  // 다음 시즌에서 바꾼 이름이 지난 시즌 화면에 섞이지 않게, 그 시즌이 끝나기 전의 연결만 쓴다.
  const ds = useMemo(() => buildDataset(snapshotsOf(state, season), state.links.filter((l) => l.at <= season.until)), [state.files, state.links, season, from]);
  const scope = useMemo(() => (ds && ds.times.length > 1 ? resolveScope(ds, choice, state.tags, state.settings, season) : null), [ds, choice, state.tags, state.settings, season]);

  const toast: AppContext['toast'] = (text, more = {}) => {
    const id = next.current++;
    setToasts((l) => [...l.slice(-2), { id, text, ...more }]);
    setTimeout(() => setToasts((l) => l.filter((t) => t.id !== id)), more.action ? 10_000 : 6000);
  };
  const run: AppContext['run'] = async (work) => {
    try { await work(); return true; } catch (e) {
      toast(e instanceof StoreError ? e.message : PROBLEM_TEXT.unknown, { bad: true });
      return false;
    }
  };

  // 고른 기간에 필요한 만큼 오래된 자료를 더 받는다.
  const needs = scope && !('error' in scope) ? scope.needs : choice.range === 'custom' ? choice.start : Infinity;
  useEffect(() => {
    if (state.phase !== 'ready' || !state.online || state.from === -Infinity) return;
    const first = season.after + 1000; // 시즌 경계보다 앞은 필요 없다
    const wanted = Math.max(first, from === Infinity && season.archived ? season.until - RECENT : choice.range === 'all' ? -Infinity : needs);
    if (wanted < from) void run(() => store.ensure(wanted, season.until + 1000));
  }, [needs, choice.range, state.online, state.phase, from, season]);
  useEffect(() => { if (state.phase === 'ready' && !store.demo && state.online) rememberRoom(); }, [state.phase, state.online]);

  // 다른 사람이 올리거나 지우면 알려준다.
  const known = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (!state.online || store.demo) return;
    const now = new Map(state.files.map((f) => [f.id, f.on ? 'on' : 'off']));
    if (known.current) {
      const came = state.files.filter((f) => f.on && known.current!.get(f.id) !== 'on' && f.t >= state.from && !store.mine.has(`${f.id}on`) && nowKst() - f.changedAt < 600_000);
      const left = state.files.filter((f) => !f.on && known.current!.get(f.id) === 'on' && !store.mine.has(`${f.id}off`));
      if (came.length) toast(came.length === 1 ? `방금 ${fmt(came[0].t)} 자료가 올라왔어요.` : `방금 자료 ${came.length}개가 올라왔어요.`);
      if (left.length) toast(`방금 자료 ${left.length}개가 휴지통으로 옮겨졌어요.`);
    }
    known.current = now;
  }, [state.files, state.online]);
  // 다른 사람이 시즌을 나누거나 합치면 화면의 자료가 갑자기 바뀌므로 까닭을 알려준다.
  const knownMarks = useRef<State['marks'] | null>(null);
  useEffect(() => {
    if (state.phase !== 'ready' || !state.online) return;
    const before = knownMarks.current, now = state.marks;
    knownMarks.current = now;
    if (!before || JSON.stringify(before) === JSON.stringify(now) || store.changedHere(now)) return;
    if (now.length > before.length) toast(`방금 ‘${now.at(-1)!.name}’이(가) 보관됐어요. 위의 ‘시즌 고르기’에서 볼 수 있어요.`);
    else if (now.length < before.length) toast(`방금 ‘${before.at(-1)!.name}’의 마감이 취소됐어요.`);
  }, [state.marks, state.phase, state.online]);

  // 화면 어디에 놓아도 올라간다.
  const [over, setOver] = useState(false), depth = useRef(0);
  const upload = (files: File[]) => setUploads({ id: next.current++, files });
  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => { if (has(e)) { depth.current++; setOver(true); } };
    const leave = (e: DragEvent) => { if (has(e) && --depth.current <= 0) { depth.current = 0; setOver(false); } };
    const hold = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) upload(files);
    };
    addEventListener('dragenter', enter); addEventListener('dragleave', leave); addEventListener('dragover', hold); addEventListener('drop', drop);
    return () => { removeEventListener('dragenter', enter); removeEventListener('dragleave', leave); removeEventListener('dragover', hold); removeEventListener('drop', drop); };
  }, []);

  if (state.phase === 'error') return <Trouble problem={state.problem ?? 'unknown'} />;
  if (state.phase === 'loading') return <Splash text="자료를 받고 있어요… 처음에는 조금 걸려요." />;

  const context: AppContext = {
    store, state, season, files, from, ds, choice, scope, picked, toast, run, upload,
    pickSeason: (end) => {
      setSeasonEnd(end);
      setPicked([]);
      // 다른 시즌의 날짜로 고른 기간은 이 시즌에서는 비어 있으므로 처음 상태로 되돌린다.
      setChoice((c) => ({ ...c, target: null, range: c.range === 'custom' ? '7d' : c.range, compare: c.compare === 'custom' ? 'prev' : c.compare, compareStart: 0, compareEnd: 0 }));
    },
    startClose: () => setClosing(true),
    choose: (patch) => setChoice((c) => ({ ...c, ...patch })),
    pick: (name) => {
      if (picked.includes(name)) setPicked(picked.filter((x) => x !== name));
      else if (picked.length >= MAX_PICK) toast(`한 번에 ${MAX_PICK}명까지 비교할 수 있어요.`);
      else setPicked([...picked, name]);
    },
    open: setOpened,
    go: (to, section) => { setTab({ tab: to, section }); scrollTo(0, 0); },
    ask: (q) => new Promise((ok) => setQuestion({ ...q, answer: (yes) => { setQuestion(null); ok(yes); } })),
  };
  return (
    <Context.Provider value={context}>
      <header class="top"><h1>동맹 통계</h1>
        <nav aria-label="화면">{TABS.map(([key, icon, name]) => <button key={key} type="button" aria-current={tab.tab === key ? 'page' : undefined} onClick={() => context.go(key)}><span aria-hidden="true">{icon}</span> {name}</button>)}</nav>
        <p class={`status${state.online ? '' : ' off'}`} role="status">{store.demo ? '체험 중' : state.online ? '● 연결됨' : '○ 연결 끊김'}</p>
      </header>
      {store.demo && <p class="demo" data-testid="demo"><b>체험용 가상 자료</b>예요. 올리거나 지워도 저장되지 않고, 새로고침하면 처음으로 돌아가요. {!configured && <a href="#setup">사이트 주인이라면 여기서 설정하세요</a>}{configured && <a href={location.pathname}>체험 끝내기</a>}</p>}
      {!state.online && !store.demo && <p class="offline" role="alert">{state.problem === 'quota' ? PROBLEM_TEXT.quota : '연결이 끊겼어요. 이 기기에 보관한 자료를 보여드리고 있어요. 연결되면 저절로 최신으로 바뀌어요.'}</p>}
      {state.marks.length > 0 && (
        <div class={`season${season.archived ? ' past' : ''}`} data-testid="season">
          {season.archived && <p><span aria-hidden="true">📦 </span>지난 시즌 <b>‘{season.name}’</b>을(를) 보고 있어요.</p>}
          <label>시즌 고르기 <select value={String(season.until)} onChange={(e) => context.pickSeason(e.currentTarget.value === 'Infinity' ? null : Number(e.currentTarget.value))}>
            {[...seasons].reverse().map((s) => <option key={s.until} value={String(s.until)}>{s.archived ? `${s.name} (${fmtDay(s.until)}까지)` : s.name}</option>)}</select></label>
          {season.archived && <button type="button" class="primary" onClick={() => context.pickSeason(null)}>현재 시즌으로 돌아가기</button>}
        </div>
      )}
      <main key={season.until}>
        {from === Infinity && tab.tab !== 'manage' ? <section class="card" role="status"><p>{state.online ? '지난 시즌 자료를 받고 있어요…' : '이 시즌 자료는 이 기기에 없어요. 인터넷에 연결되면 받을 수 있어요.'}</p></section> : <>
          {tab.tab === 'home' && <Home />}{tab.tab === 'people' && <People />}{tab.tab === 'ops' && <Ops />}{tab.tab === 'guilds' && <Guilds />}</>}
        {tab.tab === 'manage' && <Manage section={tab.section} />}
      </main>
      {picked.length > 0 && !opened && (
        <div class="actionbar compare" role="region" aria-label="비교할 사람"><div class="row"><span>{picked.map((p) => <button key={p} type="button" class="tag" aria-label={`${p} 빼기`} onClick={() => context.pick(p)}>{p} ✕</button>)}</span>
          <button type="button" class="primary" onClick={() => setOpened(picked)}>{picked.length === 1 ? '자세히 보기' : `${picked.length}명 비교하기`}</button><button type="button" class="quiet" onClick={() => setPicked([])}>모두 빼기</button></div></div>
      )}
      {uploads && <UploadDialog key={uploads.id} files={uploads.files} onClose={() => setUploads((now) => (now?.id === uploads.id ? null : now))} />}
      {closing && <CloseDialog onClose={() => setClosing(false)} />}
      {opened && <MemberDialog key={opened.join('\n')} names={opened} onClose={() => setOpened(null)} />}
      {question && <Dialog title={question.title} onClose={() => question.answer(false)}><p>{question.body}</p><div class="row end"><button type="button" onClick={() => question.answer(false)}>그만두기</button><button type="button" class={question.danger ? 'danger' : 'primary'} onClick={() => question.answer(true)}>{question.yes}</button></div></Dialog>}
      {over && <div class="drop"><p>⬇<br />여기에 놓으면 바로 올라가요</p></div>}
      <div class="toasts" aria-live="polite">{toasts.map((t) => (
        <div key={t.id} class={`toast${t.bad ? ' bad' : ''}`}>{t.text}{t.action && <button type="button" onClick={() => { t.action!.run(); setToasts((l) => l.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}</div>
      ))}</div>
    </Context.Provider>
  );
}

const Splash = ({ text }: { text: string }) => <main class="center"><div role="status"><div class="spin" /><p>{text}</p></div></main>;

/** 체험 자료로 넘어가지 않고, 무엇이 문제이고 어떻게 하면 되는지 알려준다. */
function Trouble({ problem }: { problem: Problem }) {
  const owner = ['nodb', 'denied', 'noroom', 'config'].includes(problem);
  return (
    <main class="center"><section class="card" data-testid="trouble"><h1>{problem === 'offline' ? '연결할 수 없어요' : problem === 'quota' ? '오늘은 여기까지예요' : '자료를 열 수 없어요'}</h1>
      <p>{PROBLEM_TEXT[problem]}</p>
      <div class="row"><button type="button" class="primary" onClick={() => location.reload()}>다시 해 보기</button></div>
      {problem === 'noroom' && <PasteLink />}
      {owner && (
        <details class="more"><summary>사이트 주인이라면 확인해 주세요</summary><ul>
          {problem === 'nodb' && <li>Firebase 콘솔에서 <b>Firestore Database</b>를 만들었나요? 이름이 비슷한 Realtime Database가 아니에요.</li>}
          {problem === 'denied' && <><li><b>Firestore Database</b>를 만들었나요? 이름이 비슷한 Realtime Database가 아니에요.</li><li>보안 규칙을 붙여 넣고 <b>게시</b>를 눌렀나요?</li></>}
          {problem === 'noroom' && <li>Firestore의 <b>rooms</b> 안에 링크의 비밀 키와 똑같은 문서 ID로 문서를 만들었나요?</li>}
          {problem === 'config' && <li><b>src/firebase-config.ts</b>에 붙여 넣은 값이 콘솔의 값과 같은가요?</li>}
          <li><a href="#setup">설정 도우미 열기</a></li></ul></details>
      )}</section></main>
  );
}

function PasteLink() {
  const [text, setText] = useState(''), [bad, setBad] = useState(false);
  return (
    <form onSubmit={(e) => { e.preventDefault(); const key = keyFrom(text); if (key) openKey(key); else setBad(true); }}>
      <label class="field">받은 링크 붙여 넣기<input type="text" autocomplete="off" value={text} onInput={(e) => { setText(e.currentTarget.value); setBad(false); }} /></label>
      <button type="submit" class="primary" disabled={!text.trim()}>들어가기</button>
      {bad && <p class="notice bad">링크가 맞지 않아요. 채팅에서 링크를 처음부터 끝까지 다시 복사해 주세요.</p>}
    </form>
  );
}

function NoKey({ broken }: { broken: boolean }) {
  return (
    <main class="center"><section class="card" data-testid="nokey"><h1>받은 링크로 접속해 주세요</h1>
      <p>{broken ? '링크가 중간에 잘린 것 같아요. 채팅에서 링크 전체를 다시 눌러 주세요.' : '이 사이트는 공유 링크를 받은 사람만 볼 수 있어요. 채팅으로 받은 링크를 눌러 주세요. 한 번 들어오면 이 기기가 기억해요.'}</p>
      {broken && hasSavedRoom() && <p><a href={location.pathname}>전에 쓰던 자료로 들어가기</a></p>}
      <PasteLink />
      <p class="hint"><a href={`${location.pathname}?demo`}>가상 자료로 둘러보기</a> · <a href="#setup">사이트 주인용 설정</a></p></section></main>
  );
}

const root = document.getElementById('app')!;
// 오류 글에 문서 경로(= 비밀 키)가 섞일 수 있으므로 브라우저 기록에 원문을 남기지 않는다.
addEventListener('unhandledrejection', (e) => { e.preventDefault(); console.error('처리하지 못한 오류가 있었습니다.'); });
addEventListener('hashchange', () => { if (/^#(r=|setup$)/.test(location.hash)) location.reload(); });

const entry = readEntry();
if (entry.kind === 'setup') render(<Setup />, root);
else if (entry.kind === 'nokey' || entry.kind === 'badkey') render(<NoKey broken={entry.kind === 'badkey'} />, root);
else if (entry.kind === 'demo') {
  render(<Splash text="가상 자료를 만들고 있어요…" />, root);
  setTimeout(() => {
    const { snapshots, marks } = simulateSeasons(Math.floor(nowKst() / 1000) * 1000 - 20 * 60_000);
    render(<App store={new MemoryStore(snapshots, marks)} />, root);
  });
} else if (entry.kind === 'room') {
  // 시험용 빌드는 실제 프로젝트 이름을 쓰지 않고 이 컴퓨터의 에뮬레이터에만 연결한다.
  const config = __EMULATOR__ ? { apiKey: 'demo', projectId: 'demo-alliance' } : firebaseConfig;
  render(<App store={new FirestoreStore(config, entry.key, __EMULATOR__)} />, root);
}
