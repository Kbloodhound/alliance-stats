/** 올리기 창: 파일을 읽고, 저장하고, 무엇이 반영됐는지 바로 보여준다. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { computeRates, infoAt, makePeriod } from '../core/analysis';
import { type Parsed, parseCsv, ParseError, parseFilenameTime } from '../core/parse';
import { DAY, fmt, fmtSpan, fromIso, HOUR, isoDate, isoTime, nowKst } from '../core/time';
import { eachLimit, readManifest, restoreBackup, type RestoreResult } from '../data/backup';
import { inSeason, seasonAt } from '../core/season';
import { fileId, type SaveResult } from '../data/store';
import { Dialog, PersonName, useApp } from './common';
import { SeasonNotice } from './season';
import { num } from './words';

interface Item {
  file: File;
  raw?: Uint8Array;
  parsed?: Parsed;
  t: number | null;
  errors?: string[];
  result?: SaveResult;
}

export function UploadDialog({ files, onClose }: { files: File[]; onClose: () => void }) {
  const { state, season, store, toast, run, pickSeason, go } = useApp();
  const zips = files.filter((f) => /\.zip$/i.test(f.name)), sheets = files.filter((f) => !/\.zip$/i.test(f.name));
  const [items, setItems] = useState<Item[]>(() => sheets.map((file) => ({ file, t: parseFilenameTime(file.name) })));
  const [done, setDone] = useState(0), [busy, setBusy] = useState(sheets.length > 0);
  const started = useRef(false);
  const update = (i: number, patch: Partial<Item>) => setItems((list) => list.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  const save = async (i: number, raw: Uint8Array, parsed: Parsed, t: number) => {
    try { update(i, { result: await store.upload(raw, parsed, t, sheets[i].name), t }); } catch (e) { update(i, { errors: [(e as Error).message] }); }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void eachLimit(sheets, 5, async (file, i) => {
      try {
        if (file.size > 5e6) throw new ParseError(['파일이 너무 커요. 게임에서 받은 CSV 파일이 맞는지 확인해 주세요.']);
        const raw = new Uint8Array(await file.arrayBuffer()), parsed = await parseCsv(raw), t = parseFilenameTime(file.name);
        update(i, { raw, parsed });
        if (t !== null) await save(i, raw, parsed, t);
      } catch (e) {
        update(i, { errors: e instanceof ParseError ? e.errors : ['파일을 읽지 못했어요. 파일을 닫고 다시 올려 주세요.'] });
      }
      setDone((d) => d + 1);
    }).finally(() => setBusy(false));
  }, []);

  const by = (...s: SaveResult['status'][]) => items.filter((i) => i.result && s.includes(i.result.status));
  const good = by('saved', 'restored'), same = by('duplicate'), bad = [...by('conflict', 'invalid'), ...items.filter((i) => i.errors)], waiting = items.filter((i) => i.parsed && i.t === null && !i.errors);
  const undo = () => run(async () => {
    await store.trash(good.map((i) => fileId(i.result!.t, i.parsed!.hash)), true);
    toast(`방금 올린 ${good.length}개를 휴지통으로 옮겼어요.`);
    onClose();
  });
  // 시즌은 파일 시각으로 정해지므로, 보고 있지 않은 시즌에 들어간 파일이 있으면 알려준다.
  const here = good.filter((i) => inSeason(season, i.result!.t));
  const elsewhere = new Map<number, Item[]>();
  for (const i of good) { const s = seasonAt(state.marks, i.result!.t); if (s.until !== season.until) elsewhere.set(s.until, [...(elsewhere.get(s.until) ?? []), i]); }
  return (
    <Dialog title={busy ? '올리는 중…' : zips.length && !sheets.length ? '백업 되살리기' : waiting.length ? '시각을 알려 주세요' : good.length ? '다 올렸어요' : '올리기 결과'} onClose={onClose}>
      {busy && <><progress max={sheets.length} value={done} /><p role="status">{sheets.length}개 중 {done}개</p></>}
      {!busy && good.length > 0 && (
        <div class="done" data-testid="upload-done">
          <p class="big-line">✅ {good.length === 1 ? <><b>{fmt(good[0].result!.t)}</b> 자료 · {good[0].parsed!.sheet.names.length}명</> : <><b>{good.length}개</b>를 반영했어요</>}</p>
          {here.length > 0 && <Changed items={here} />}
          {[...elsewhere].map(([until, list]) => { const s = seasonAt(state.marks, list[0].result!.t); return (
            <p class="notice" key={until}>{list.length}개는 파일 시각에 맞춰 {s.archived ? <>지난 시즌 <b>‘{s.name}’</b></> : <b>현재 시즌</b>}에 넣었어요. <button type="button" class="link" onClick={() => { pickSeason(s.archived ? s.until : null); go('home'); onClose(); }}>그 시즌 보기</button></p>
          ); })}
          <SeasonNotice onAct={onClose} />
        </div>
      )}
      {!busy && same.length > 0 && <p class="notice">{same.length === 1 ? same[0].result!.message : `${same.length}개는 이미 있어서 건너뛰었어요.`}</p>}
      {items.map((it, i) => (it.parsed && it.t === null && !it.errors ? <AskTime key={i} item={it} onSave={(t) => save(i, it.raw!, it.parsed!, t)} /> : null))}
      {bad.length > 0 && (
        <div class="problems"><h3>⚠ 올리지 못한 파일 {bad.length}개</h3>
          {bad.map((it) => <div key={it.file.name}><b>{it.file.name}</b><ul>{(it.errors ?? [it.result!.message]).map((e) => <li key={e}>{e}</li>)}</ul></div>)}
          <p class="hint">문제가 있는 파일은 조금도 저장하지 않았어요. 다른 파일에는 영향이 없어요.</p>
        </div>
      )}
      {[...new Set(good.flatMap((i) => i.result!.warnings))].map((w) => <p class="notice" key={w}>{w}</p>)}
      {zips.map((z) => <Restore key={z.name} file={z} />)}
      {!busy && (
        <div class="row end">
          {good.length > 0 && <button type="button" class="quiet" onClick={undo}>잘못 올렸어요(되돌리기)</button>}
          <button type="button" class="primary" onClick={onClose}>{waiting.length ? '나중에 하기' : '확인'}</button>
        </div>
      )}
    </Dialog>
  );
}

function AskTime({ item, onSave }: { item: Item; onSave: (t: number) => Promise<void> }) {
  const [date, setDate] = useState(isoDate(nowKst())), [time, setTime] = useState(isoTime(nowKst())), [busy, setBusy] = useState(false);
  const t = fromIso(date, time);
  return (
    <div class="ask"><p><b>{item.file.name}</b><br />파일 이름에 시각이 없어요. 게임에서 <b>언제 받은 자료</b>인가요?</p>
      <div class="row"><input type="date" aria-label="받은 날짜" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
        <input type="time" step={1} aria-label="받은 시각" value={time} onInput={(e) => setTime(e.currentTarget.value)} />
        <button type="button" class="primary" disabled={t === null || busy} onClick={() => { setBusy(true); void onSave(t!).finally(() => setBusy(false)); }}>이 시각으로 저장</button></div>
      <p class="hint">한국 시각으로 적어 주세요.</p></div>
  );
}

/** 방금 올린 자료 가운데 가장 최근 것과 바로 앞 자료의 차이 */
function Changed({ items }: { items: Item[] }) {
  const { ds, state } = useApp();
  const t = Math.max(...items.map((i) => i.result!.t));
  const info = useMemo(() => {
    const k = ds?.times.indexOf(t) ?? -1;
    if (!ds || k < 1) return null;
    const before = ds.times[k - 1], p = [makePeriod(before, t)], merit = computeRates(ds, '전공', p).gain;
    const here = (when: number) => new Set(ds.members.filter((m) => infoAt(ds, m, when)?.t === when));
    const now = here(t), old = here(before);
    const top = ds.members.map((m, i) => [m, merit[i]] as const).filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]);
    return { before, hours: (t - before) / HOUR, active: top.length, top: top.slice(0, 3), came: [...now].filter((m) => !old.has(m)), left: [...old].filter((m) => !now.has(m)) };
  }, [ds, t]);
  if (!state.files.some((f) => f.on && f.t === t)) return <p class="hint" role="status">화면에 반영하고 있어요…</p>;
  if (!info) return <p>{ds && ds.times.length < 2 ? '첫 자료예요. 하나만 더 올리면 얼마나 늘었는지 보여드려요.' : '가장 앞선 자료예요. 뒤의 자료와 견주는 데 쓰여요.'}</p>;
  return (
    <ul class="why">
      <li>바로 앞 자료({fmt(info.before)})부터 <b>{info.hours > 30 * 24 ? `${Math.round(info.hours / 24)}일` : fmtSpan(info.hours)}</b> 동안 <b>{info.active}명</b>이 전공을 벌었어요.</li>
      {info.top.length > 0 && <li>가장 많이 번 사람: {info.top.map(([m, x]) => <span key={m}><PersonName name={m} /> {num(x)} </span>)}</li>}
      {info.came.length > 0 && <li>새로 온 사람 {info.came.length}명: {info.came.slice(0, 5).join(', ')}{info.came.length > 5 && ' 외'}</li>}
      {info.left.length > 0 && <li>명단에서 빠진 사람 {info.left.length}명: {info.left.slice(0, 5).join(', ')}{info.left.length > 5 && ' 외'}</li>}
      {info.hours * HOUR > DAY && <li>앞 자료와 하루 넘게 떨어져 있어요. 자주 올릴수록 정확해져요.</li>}
    </ul>
  );
}

export function Restore({ file }: { file: File }) {
  const { store } = useApp();
  const [state, setState] = useState<{ zip?: Uint8Array; count?: number; error?: string; done?: [number, number]; result?: RestoreResult }>({});
  useEffect(() => {
    file.arrayBuffer().then((b) => { const zip = new Uint8Array(b); setState({ zip, count: readManifest(zip).files.length }); })
      .catch((e) => setState({ error: (e as Error).message }));
  }, [file]);
  const start = async () => {
    setState((s) => ({ ...s, done: [0, s.count!] }));
    try {
      const result = await restoreBackup(store, state.zip!, (a, b) => setState((s) => ({ ...s, done: [a, b] })));
      setState((s) => ({ ...s, result }));
    } catch (e) { setState({ error: (e as Error).message }); }
  };
  if (state.error) return <p class="notice bad">{state.error}</p>;
  if (state.result) {
    return <div data-testid="restore-done"><p class="big-line">✅ {state.result.saved}개를 되살렸어요.</p>{state.result.skipped > 0 && <p>{state.result.skipped}개는 이미 있어서 그대로 두었어요.</p>}
      {state.result.seasons > 0 && <p>지난 시즌 구분 {state.result.seasons}개도 되살렸어요.</p>}
      {state.result.failed.length > 0 && <div class="problems"><h3>⚠ 되살리지 못한 자료 {state.result.failed.length}개</h3><ul>{state.result.failed.slice(0, 20).map((f) => <li key={f}>{f}</li>)}</ul><p class="hint">같은 백업 파일을 다시 넣으면 빠진 것만 채워요.</p></div>}</div>;
  }
  if (state.done) return <><progress max={state.done[1] || 1} value={state.done[0]} /><p role="status">{state.done[1]}개 중 {state.done[0]}개 되살리는 중… 창을 닫지 마세요.</p></>;
  if (state.count === undefined) return <p role="status">백업 파일을 읽고 있어요…</p>;
  return <div class="ask"><p>백업 파일이에요. 자료 <b>{state.count}개</b>를 되살릴까요? 지금 있는 자료는 그대로 두고, 없는 것만 채워요.</p><button type="button" class="primary" onClick={() => void start()}>되살리기</button></div>;
}
