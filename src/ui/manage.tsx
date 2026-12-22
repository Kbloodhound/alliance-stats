/** 자료 관리: 올린 자료, 휴지통, 이름 연결, 설정, 백업, 공유 */
import { type ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { checkWeekReset, renameCandidates } from '../core/events';
import { download } from '../core/export';
import { compareText } from '../core/parse';
import { dayStart, fmt, fmtDay, fmtTime, isoDate, nowKst, WEEKDAYS } from '../core/time';
import { makeBackup } from '../data/backup';
import type { FileEntry } from '../data/store';
import { copyText, Dialog, Empty, UploadButton, useApp } from './common';
import { forgetRoom, shareLink } from './room';
import { Seasons } from './season';
import { Restore } from './upload';

export type Section = 'files' | 'seasons' | 'trash' | 'names' | 'settings' | 'backup' | 'share';

export function Manage({ section }: { section?: string }) {
  const { state, store, season, files } = useApp();
  const trash = files.filter((f) => !f.on && !f.empty), where = state.marks.length ? <small> {season.name}</small> : null;
  return (
    <>
      <Part id="files" title={<>올린 자료 {files.filter((f) => f.on).length}개{where}</>} open={!section || section === 'files'}><Files /></Part>
      <Part id="seasons" title="시즌 마감과 지난 시즌" open={section === 'seasons'}><Seasons /></Part>
      <Part id="trash" title={<>휴지통 {trash.length}개{where}</>} open={section === 'trash'}><Trash files={trash} /></Part>
      <Part id="names" title="이름이 바뀐 사람 잇기" open={section === 'names'}><Names /></Part>
      <Part id="settings" title="설정" open={section === 'settings'}><SettingsForm key={JSON.stringify(state.settings)} /></Part>
      <Part id="backup" title="백업과 되살리기" open={section === 'backup'}><Backup /></Part>
      {!store.demo && <Part id="share" title="다른 사람에게 링크 보내기" open={section === 'share'}><Share /></Part>}
    </>
  );
}

function Part({ id, title, open, children }: { id: string; title: ComponentChildren; open: boolean; children: ComponentChildren }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [shown, setShown] = useState(open);
  useEffect(() => { if (open) { setShown(true); if (id !== 'files') ref.current?.scrollIntoView({ block: 'start' }); } }, [open]);
  return <details ref={ref} class="card part" id={id} open={shown} onToggle={(e) => setShown(e.currentTarget.open)}><summary><h2>{title}</h2></summary>{shown && children}</details>;
}

function Files() {
  const { state, season, files: mine, from, store, ask, run, toast } = useApp();
  const [picked, setPicked] = useState<string[]>([]), [days, setDays] = useState(7);
  const files = mine.filter((f) => f.on && f.t >= from).reverse(), locked = season.archived;
  const byDay = new Map<number, FileEntry[]>();
  for (const f of files) byDay.set(dayStart(f.t), [...(byDay.get(dayStart(f.t)) ?? []), f]);
  const chosen = picked.filter((id) => files.some((f) => f.id === id));
  const remove = async (ids: string[]) => {
    if (!await ask({ title: `자료 ${ids.length}개를 지울까요?`, body: '모두의 화면에서 바로 빠져요. 휴지통에서 언제든 되돌릴 수 있어요.', yes: '휴지통으로 옮기기', danger: true })) return;
    if (await run(() => store.trash(ids))) {
      setPicked([]);
      toast(`${ids.length}개를 휴지통으로 옮겼어요.`, { action: { label: '되돌리기', run: () => void run(async () => { for (const id of ids) await store.restore(id); }) } });
    }
  };
  const original = (f: FileEntry) => run(async () => download(f.name.endsWith('.csv') ? f.name : `${f.name}.csv`, await store.raw(f.id) as BlobPart, 'text/csv'));
  if (from === Infinity) return <Empty>지난 시즌 자료를 받고 있어요…</Empty>;
  if (!files.length) return <><Empty>{locked ? '이 시즌에는 자료가 없어요.' : '아직 올린 자료가 없어요.'}</Empty><UploadButton /></>;
  return (
    <>
      {locked && <p class="notice">🔒 보관된 시즌이라 자료를 지울 수 없어요. 꼭 지워야 하면 아래 ‘시즌 마감과 지난 시즌’에서 먼저 마감을 취소해 주세요.</p>}
      {[...byDay].slice(0, days).map(([d, list], i) => (
        <details key={d} class="day-files" open={i === 0}><summary>{fmtDay(d)} <small>{list.length}개</small></summary>
          {!locked && <label class="all"><input type="checkbox" checked={list.every((f) => chosen.includes(f.id))}
            onChange={(e) => setPicked(e.currentTarget.checked ? [...new Set([...chosen, ...list.map((f) => f.id)])] : chosen.filter((id) => !list.some((f) => f.id === id)))} /> 이날 모두 고르기</label>}
          <ul class="files">{list.map((f) => (
            <li key={f.id}><label>{!locked && <input type="checkbox" checked={chosen.includes(f.id)} onChange={() => setPicked(chosen.includes(f.id) ? chosen.filter((x) => x !== f.id) : [...chosen, f.id])} />}
              <span><b>{fmtTime(f.t)}</b> · {f.people}명{f.broken && <em class="bad"> 읽을 수 없는 자료</em>}<small>올린 때 {fmt(f.uploadedAt)}</small></span></label>
              <span class="acts"><button type="button" class="quiet" onClick={() => original(f)}>원본 받기</button>{!locked && <button type="button" class="quiet" aria-label={`${fmt(f.t)} 자료 지우기`} onClick={() => remove([f.id])}>지우기</button>}</span></li>
          ))}</ul></details>
      ))}
      <div class="row">
        {byDay.size > days && <button type="button" onClick={() => setDays(days + 30)}>앞의 날도 보기 ({byDay.size - days}일 더)</button>}
        {from > season.after + 1000 && <button type="button" disabled={state.loadingOlder} onClick={() => run(() => store.ensure(season.after + 1000, season.until + 1000))}>{state.loadingOlder ? '받는 중…' : '더 오래된 자료 불러오기'}</button>}
      </div>
      {chosen.length > 0 && <div class="actionbar"><div class="row"><b>{chosen.length}개 골랐어요</b><button type="button" class="danger" onClick={() => remove(chosen)}>고른 자료 지우기</button><button type="button" class="quiet" onClick={() => setPicked([])}>취소</button></div></div>}
    </>
  );
}

function Trash({ files }: { files: FileEntry[] }) {
  const { season, store, ask, run, toast } = useApp();
  if (!files.length) return <Empty>휴지통이 비어 있어요.</Empty>;
  const restore = (f: FileEntry) => run(async () => {
    const ok = await store.restore(f.id);
    toast(ok ? `${fmt(f.t)} 자료를 되돌렸어요.` : `${fmt(f.t)}에는 다른 자료가 이미 있어요. 그 자료를 먼저 지우면 되돌릴 수 있어요.`, { bad: !ok });
  });
  const purge = async (list: FileEntry[]) => {
    if (await ask({ title: `${list.length}개를 완전히 지울까요?`, body: '다시는 되돌릴 수 없어요. 걱정되면 먼저 백업을 받아 두세요.', yes: '완전히 지우기', danger: true })
      && await run(() => store.purge(list.map((f) => f.id)))) toast('완전히 지웠어요.');
  };
  return (
    <><ul class="files">{[...files].reverse().map((f) => (
      <li key={f.id}><span><b>{fmt(f.t)}</b> · {f.people}명<small>지운 때 {fmt(f.changedAt)}</small></span>
        <span class="acts"><button type="button" onClick={() => restore(f)}>되돌리기</button>{!season.archived && <button type="button" class="quiet" onClick={() => purge([f])}>완전히 지우기</button>}</span></li>
    ))}</ul>{files.length > 1 && !season.archived && <button type="button" class="quiet" onClick={() => purge(files)}>휴지통 비우기</button>}</>
  );
}

function Names() {
  const { ds, state, store, run, toast } = useApp();
  const [old, setOld] = useState(''), [fresh, setFresh] = useState('');
  const candidates = useMemo(() => (ds ? renameCandidates(ds) : []), [ds]);
  const seen = useMemo(() => {
    const first = new Map<string, number>(), last = new Map<string, number>();
    for (const list of ds?.records.values() ?? []) for (const r of list) { if (!first.has(r.name)) first.set(r.name, r.t); last.set(r.name, Math.max(last.get(r.name) ?? 0, r.t)); }
    return { first, last };
  }, [ds]);
  const link = (oldName: string, newName: string, at: number) => run(() => store.changeLinks((l) => [...l.filter((x) => !(x.oldName === oldName && x.at === at)), { oldName, newName, at }]))
    .then((ok) => { if (ok) { toast(`${oldName} → ${newName} 기록을 이었어요.`); setOld(''); setFresh(''); } });
  const gone = ds ? [...seen.last].filter(([, t]) => t < ds.end).sort((a, b) => b[1] - a[1]) : [];
  const came = ds ? [...seen.first].filter(([, t]) => t > ds.start && (!old || t > (seen.last.get(old) ?? 0))).sort((a, b) => b[1] - a[1]) : [];
  return (
    <>
      <p class="sub">게임 파일에는 사람마다 고유 번호가 없어서, 이름을 바꾸면 다른 사람으로 보여요. 이어 주면 예전 기록까지 한 사람으로 봐요.</p>
      {candidates.map((c) => <div class="ask" key={c.oldName + c.newName}><p><b>{c.oldName}</b> → <b>{c.newName}</b> · {fmt(c.at)}부터. 총량이 그대로 이어져요.</p><button type="button" onClick={() => link(c.oldName, c.newName, c.at)}>같은 사람이에요</button></div>)}
      <h3>직접 잇기</h3>
      {!gone.length || !came.length && !old ? <Empty>사라진 이름과 새로 나타난 이름이 모두 있어야 이을 수 있어요.</Empty> : (
        <div class="row">
          <label class="field">예전 이름<select value={old} onChange={(e) => { setOld(e.currentTarget.value); setFresh(''); }}><option value="">고르세요</option>{gone.map(([n, t]) => <option key={n} value={n}>{n} ({fmt(t)}까지)</option>)}</select></label>
          <label class="field">새 이름<select value={fresh} disabled={!old} onChange={(e) => setFresh(e.currentTarget.value)}><option value="">{old && !came.length ? '이어질 이름이 없어요' : '고르세요'}</option>{came.map(([n, t]) => <option key={n} value={n}>{n} ({fmt(t)}부터)</option>)}</select></label>
          <button type="button" class="primary" disabled={!old || !fresh} onClick={() => link(old, fresh, seen.first.get(fresh)!)}>잇기</button>
        </div>
      )}
      {state.links.length > 0 && <><h3>이어 놓은 이름</h3><ul class="files">{[...state.links].sort((a, b) => compareText(a.newName, b.newName)).map((l) => (
        <li key={`${l.oldName}${l.at}`}><span><b>{l.oldName} → {l.newName}</b><small>{fmt(l.at)}부터</small></span>
          <button type="button" class="quiet" onClick={() => run(() => store.changeLinks((all) => all.filter((x) => !(x.oldName === l.oldName && x.at === l.at)))).then((ok) => ok && toast('연결을 끊었어요.'))}>연결 끊기</button></li>
      ))}</ul></>}
    </>
  );
}

function SettingsForm() {
  const { ds, state, store, run, toast } = useApp();
  const [s, setS] = useState(state.settings);
  const checks = useMemo(() => (ds ? checkWeekReset(ds, s.resetDay, s.resetHour) : []), [ds, s.resetDay, s.resetHour]);
  const bad = s.opMin >= s.opMax;
  return (
    <>
      <div class="row">
        <label class="field">‘이번 주’가 다시 시작되는 요일<select value={s.resetDay} onChange={(e) => setS({ ...s, resetDay: Number(e.currentTarget.value) })}>{[...WEEKDAYS].map((d, i) => <option key={d} value={i}>{d}요일</option>)}</select></label>
        <label class="field">시각<select value={s.resetHour} onChange={(e) => setS({ ...s, resetHour: Number(e.currentTarget.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h === 0 ? '0시(자정)' : `${h}시`}</option>)}</select></label>
      </div>
      {checks.length > 0 && <p class={`notice${checks.at(-1)!.matches ? '' : ' bad'}`}>{checks.at(-1)!.matches ? '✔ 올라온 자료와 맞아요.' : '✕ 올라온 자료와 달라요.'} 가장 최근에는 {fmt(checks.at(-1)!.start)}와 {fmt(checks.at(-1)!.end)} 사이에 초기화됐어요.</p>}
      <div class="row">
        <label class="field">작계는 짧으면(분)<input type="number" min={5} max={600} value={s.opMin} onInput={(e) => setS({ ...s, opMin: Math.min(Math.max(Math.round(Number(e.currentTarget.value)) || 5, 5), 600) })} /></label>
        <label class="field">길면(분)<input type="number" min={5} max={600} value={s.opMax} onInput={(e) => setS({ ...s, opMax: Math.min(Math.max(Math.round(Number(e.currentTarget.value)) || 5, 5), 600) })} /></label>
      </div>
      <p class="hint">‘작계 같아 보이는 칸’을 추천할 때 써요. 설정은 이 링크를 쓰는 모두에게 함께 바뀌어요.</p>
      {bad && <p class="notice bad">짧은 쪽이 긴 쪽보다 작아야 해요.</p>}
      <button type="button" class="primary" disabled={bad || JSON.stringify(s) === JSON.stringify(state.settings)} onClick={() => run(() => store.saveSettings(s)).then((ok) => ok && toast('설정을 저장했어요.'))}>저장</button>
    </>
  );
}

function Backup() {
  const { state, store, run } = useApp();
  const [busy, setBusy] = useState<string | null>(null), [file, setFile] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <p class="sub">링크를 가진 사람은 누구나 자료를 지울 수 있어요. 가끔 백업을 받아 두면 언제든 그대로 되살릴 수 있어요. 전체 백업에는 지난 시즌도 모두 들어 있어요.</p>
      <div class="row">
        <button type="button" class="primary" disabled={!!busy || !state.files.some((f) => !f.empty)} onClick={async () => {
          setBusy('모으는 중…');
          await run(async () => download(`동맹통계_백업_${isoDate(nowKst())}.zip`, await makeBackup(store, (a, b) => setBusy(`${b}개 중 ${a}개`)), 'application/zip'));
          setBusy(null);
        }}>{busy ?? '⬇ 전체 백업 받기'}</button>
        <button type="button" onClick={() => input.current!.click()}>백업 파일로 되살리기</button>
        <input ref={input} type="file" accept=".zip" hidden data-testid="backup-file" onChange={(e) => { setFile(e.currentTarget.files?.[0] ?? null); e.currentTarget.value = ''; }} />
      </div>
      {file && <Dialog title="백업 되살리기" onClose={() => setFile(null)}><Restore file={file} /></Dialog>}
    </>
  );
}

function Share() {
  const { toast, ask } = useApp();
  return (
    <>
      <p class="sub">이 링크를 받은 사람은 로그인 없이 보기, 올리기, 지우기를 모두 할 수 있어요. <b>믿는 사람에게만 보내고, 공개된 곳에는 올리지 마세요.</b></p>
      <div class="row"><button type="button" class="primary" onClick={async () => toast(await copyText(shareLink()) ? '링크를 복사했어요. 채팅창에 붙여 넣으세요.' : '복사하지 못했어요. 다른 브라우저에서 다시 해 주세요.')}>공유 링크 복사</button>
        <button type="button" class="quiet" onClick={async () => { if (await ask({ title: '이 기기에서 링크를 지울까요?', body: '이 기기에 보관한 자료도 지워요. 저장소의 자료는 그대로예요. 다시 보려면 받은 링크로 들어와야 해요.', yes: '이 기기에서 지우기', danger: true })) void forgetRoom(); }}>이 기기에서 나가기</button></div>
    </>
  );
}
