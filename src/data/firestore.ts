/**
 * Firestore 창고.
 *
 * rooms/{키}/files/{시각_지문}  올린 파일 1개 = 문서 1개(압축한 원본 포함)
 * rooms/{키}/locks/{시각}       같은 시각에 두 파일이 켜지지 않게 하는 자리표
 * rooms/{키}/meta/{이름}        작계 표시(tags), 닉네임 연결(links), 설정과 시즌 구분(settings)
 *
 * 읽기를 아끼는 방법: 받은 파일은 기기에 보관하고, 문서마다 적힌 마지막 변경 시각(rev)이
 * 지난번에 본 것보다 뒤인 문서만 실시간으로 받는다. 새 기기는 현재 시즌의 최근 45일만 먼저 받고 더 오래된 것과 지난 시즌은 필요할 때 받는다.
 */
import { type FirebaseOptions, initializeApp } from 'firebase/app';
import {
  Bytes, collection, connectFirestoreEmulator, doc, type DocumentData, type Firestore, FirestoreError, getDocFromServer, getDocsFromServer, initializeFirestore,
  limit, memoryLocalCache, onSnapshot, orderBy, query, type QueryDocumentSnapshot, runTransaction, serverTimestamp, setLogLevel, Timestamp, type Transaction, where,
} from 'firebase/firestore';
import type { Parsed } from '../core/parse';
import { sha256 } from '../core/parse';
import { DAY, HOUR, stamp, unstamp } from '../core/time';
import type { Mark } from '../core/season';
import { type Cache, type CachedFile, openCache, type Sync } from './cache';
import { joinSpans, missingSpans, type Span } from './spans';
import { type CommitStatus, type FileEntry, type MetaName, readMeta, type Problem, Store, StoreError, unpack, unpackSheet } from './store';

const FIRST_DAYS = 45;
const PAGE = 300;
/** 서버에 적힌 시각이 앞선 변경이 조금 늦게 보일 수 있어, 방금 바뀐 자료는 이만큼 겹쳐서 다시 확인한다. */
const OVERLAP = 60_000;

export function problemOf(error: unknown): Problem {
  if (error instanceof StoreError) return error.kind;
  switch ((error as FirestoreError)?.code) {
    case 'permission-denied': case 'unauthenticated': return 'denied';
    case 'unavailable': case 'deadline-exceeded': return 'offline';
    case 'not-found': case 'failed-precondition': return 'nodb';
    case 'resource-exhausted': return 'quota';
    case 'invalid-argument': return 'config';
    default: return 'unknown';
  }
}
const pause = () => new Promise((r) => setTimeout(r));
const toKst = (ts: unknown) => (ts instanceof Timestamp ? ts.toMillis() + 9 * HOUR : 0);
const later = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];

export class FirestoreStore extends Store {
  readonly demo = false;
  private db: Firestore;
  private cache!: Cache;
  private sync: Sync | undefined;
  private first = Infinity;
  private older: Promise<void> = Promise.resolve();
  private applying: Promise<void> = Promise.resolve();
  private stops: (() => void)[] = [];

  constructor(config: FirebaseOptions, private room: string, private emulator = '') {
    super();
    setLogLevel('silent'); // 라이브러리의 오류 글에는 문서 경로(= 방 키)가 들어갈 수 있다
    this.db = initializeFirestore(initializeApp(config, `room-${Math.random()}`), { localCache: memoryLocalCache() });
    if (emulator) {
      const [host, port] = emulator.split(':');
      connectFirestoreEmulator(this.db, host, Number(port));
    }
  }
  private at = (name: 'files' | 'locks' | 'meta', id: string) => doc(this.db, 'rooms', this.room, name, id);
  private all = (name: 'files' | 'meta') => collection(this.db, 'rooms', this.room, name);

  /** 저장소의 원래 오류를 쉬운 말로 바꾼다. */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (e) { throw new StoreError(problemOf(e)); }
  }

  async start(): Promise<void> {
    for (const stop of this.stops.splice(0)) stop();
    // 보관함 이름에 키를 그대로 쓰지 않는다.
    this.cache = await openCache(`alliance-${(await sha256(`${this.emulator}|${this.db.app.options.projectId}|${this.room}`)).slice(0, 24)}`);
    const kept = await this.cache.load().catch(() => ({ files: [], sync: undefined, meta: {} as Record<string, string> }));
    this.sync = kept.sync;
    const cached = !!kept.sync;
    if (cached) {
      this.first = kept.sync!.first;
      this.set({
        files: kept.files.sort((a, b) => a.t - b.t), ...this.spansOf(kept.sync!), phase: 'ready',
        tags: readMeta.tags(kept.meta.tags), links: readMeta.links(kept.meta.links), settings: readMeta.settings(kept.meta.settings), marks: readMeta.marks(kept.meta.settings) ?? [],
      });
    }
    try {
      const room = await getDocFromServer(doc(this.db, 'rooms', this.room));
      if (!room.exists()) throw new StoreError('noroom');
      if (!this.sync) await this.loadRecent();
    } catch (e) {
      const problem = problemOf(e);
      // 인터넷만 끊긴 것이면 보관해 둔 자료를 계속 보여준다.
      if (cached && (problem === 'offline' || problem === 'quota')) {
        this.set({ online: false, problem });
        this.retryWhenOnline();
        return;
      }
      this.set({ phase: 'error', problem, online: false });
      return;
    }
    this.listen();
  }

  private retryWhenOnline(): void {
    const timer = setTimeout(go, 20_000);
    const self = this;
    function go() {
      clearTimeout(timer);
      removeEventListener('online', go);
      void self.start();
    }
    addEventListener('online', go);
    this.stops.push(() => { clearTimeout(timer); removeEventListener('online', go); });
  }

  /** 저장소의 첫 자료까지 다 받았으면 '전부 있음'으로 바꾼다. */
  private from = (t: number) => (t <= this.first ? -Infinity : t);
  private spansOf = (s: Sync) => ({ from: this.from(s.from), spans: (s.spans ?? []).map(([a, b]): Span => [this.from(a), b]) });

  /** 새 기기의 첫 접속: 현재 시즌의 최근 자료만 받는다. */
  private async loadRecent(): Promise<void> {
    const files = this.all('files');
    const [settings, last, first] = await Promise.all([getDocFromServer(this.at('meta', 'settings')),
      getDocsFromServer(query(files, orderBy('t', 'desc'), limit(1))), getDocsFromServer(query(files, orderBy('t'), limit(1)))]);
    const marks = (settings.exists() ? readMeta.marks(String(settings.get('json'))) : null) ?? [];
    let from = -Infinity;
    const docs: QueryDocumentSnapshot[] = [];
    if (!last.empty) {
      this.first = unstamp(first.docs[0].get('t')) ?? -Infinity;
      from = (unstamp(last.docs[0].get('t')) ?? 0) - FIRST_DAYS * DAY;
      // 지난 시즌은 마지막 파일 하나만 받는다. 늦게 올라온 파일이 어느 시즌에 이어지는지 견주는 데 쓴다.
      from = Math.max(from, marks.at(-1)?.end ?? -Infinity);
      docs.push(...(await getDocsFromServer(query(files, where('t', '>=', stamp(from)), orderBy('t')))).docs);
    }
    this.sync = { cursor: [0, 0], cursorAt: Date.now(), checkedAt: 0, from, first: this.first };
    await this.apply(docs, true);
    this.set({ from: this.from(from), marks });
  }

  /** 받은 문서를 읽어 보관하고 화면에 반영한다. */
  private async apply(docs: QueryDocumentSnapshot[], advance: boolean): Promise<void> {
    const fresh: CachedFile[] = [];
    let cursor = this.sync!.cursor;
    for (const [i, d] of docs.entries()) {
      const item = this.read(d);
      if (item) fresh.push(item);
      const rev = d.get('rev');
      if (rev instanceof Timestamp && later([rev.seconds, rev.nanoseconds], cursor) > 0) cursor = [rev.seconds, rev.nanoseconds];
      if (i % 40 === 39) await pause();
    }
    if (advance && later(cursor, this.sync!.cursor) > 0) this.sync = { ...this.sync!, cursor, cursorAt: Date.now() };
    for (const f of fresh) this.first = Math.min(this.first, f.entry.t);
    this.sync = { ...this.sync!, first: this.first };
    await this.cache.save(fresh, this.sync).catch(() => { /* 저장 공간이 모자라면 다음에 다시 받는다 */ });
    if (!fresh.length) return;
    const byId = new Map(this.state.files.map((f) => [f.id, f]));
    for (const { entry } of fresh) if ((byId.get(entry.id)?.changedAt ?? 0) <= entry.changedAt) byId.set(entry.id, entry);
    this.set({ files: [...byId.values()].sort((a, b) => a.t - b.t) });
  }

  private read(d: QueryDocumentSnapshot<DocumentData>): CachedFile | null {
    const v = d.data({ serverTimestamps: 'estimate' });
    const t = unstamp(String(v.t));
    if (t === null || !(v.gz instanceof Bytes)) return null;
    const gz = v.gz.toUint8Array();
    const entry: FileEntry = {
      id: d.id, t, hash: String(v.h), people: Number(v.n), name: String(v.f), on: v.on === true, uploadedAt: toKst(v.up), changedAt: toKst(v.rev), empty: !gz.length,
    };
    if (gz.length && entry.on) {
      try { entry.sheet = unpackSheet(gz); } catch { entry.broken = true; }
    }
    return { entry, gz };
  }

  private listen(): void {
    const s = this.sync!;
    const [sec, nano] = s.cursor;
    const settled = s.checkedAt - s.cursorAt > OVERLAP;
    const since = settled ? new Timestamp(sec, nano) : Timestamp.fromMillis(Math.max(sec * 1000 - OVERLAP, 0));
    const fail = (e: FirestoreError) => {
      const problem = problemOf(e);
      this.set({ online: false, problem, phase: problem === 'offline' || problem === 'quota' ? this.state.phase : 'error' });
    };
    const q = query(this.all('files'), where('rev', '>', since), orderBy('rev'));
    this.stops.push(onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
      const docs = snap.docChanges().filter((c) => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites).map((c) => c.doc);
      const live = !snap.metadata.fromCache;
      this.applying = this.applying.then(async () => {
        if (live) this.sync = { ...this.sync!, checkedAt: Date.now() };
        if (docs.length || live) await this.apply(docs, true);
        this.set({ online: live, phase: 'ready', problem: live ? undefined : 'offline' });
      });
    }, fail));
    this.stops.push(onSnapshot(this.all('meta'), (snap) => {
      const meta = Object.fromEntries(snap.docs.map((d) => [d.id, String(d.get('json'))]));
      if (snap.metadata.fromCache && snap.empty) return;
      void this.cache.saveMeta(meta).catch(() => {});
      this.set({ tags: readMeta.tags(meta.tags), links: readMeta.links(meta.links), settings: readMeta.settings(meta.settings), marks: this.marksFrom(meta.settings) });
    }, fail));
    const timer = setInterval(() => {
      if (!this.state.online) return;
      this.sync = { ...this.sync!, checkedAt: Date.now() };
      void this.cache.save([], this.sync).catch(() => {});
    }, OVERLAP + 5000);
    this.stops.push(() => clearInterval(timer));
  }

  /** 옛 화면이 지운 시즌 구분이면 알고 있던 것을 그대로 쓰고, 저장소에도 다시 넣는다. */
  private marksFrom(text: string | undefined): Mark[] {
    const found = readMeta.marks(text), known = this.state.marks;
    if (!found && known.length) void this.healMarks(known).catch(() => { /* 다음 접속 때 다시 한다 */ });
    return found ?? known;
  }

  ensure(a: number, b = Infinity): Promise<void> {
    return this.older = this.older.catch(() => {}).then(() => this.guard(async () => {
      if (!this.sync) return;
      const missing = missingSpans([...this.state.spans, [this.state.from, Infinity]], a, b);
      if (!missing.length) return;
      this.set({ loadingOlder: true });
      try {
        for (const [low, high] of missing.reverse()) {
          for (let from = high; from > low;) {
            let next = low; // 저장소의 첫 자료보다 앞은 물어보지 않아도 비어 있다
            if (this.from(from) !== -Infinity) {
              const lower = low === -Infinity ? [] : [where('t', '>=', stamp(low))];
              const page = await getDocsFromServer(query(this.all('files'), where('t', '<', stamp(from)), ...lower, orderBy('t', 'desc'), limit(PAGE)));
              await this.apply(page.docs, false);
              if (page.size === PAGE) next = unstamp(page.docs[PAGE - 1].get('t'))!;
            }
            const spans = joinSpans([...(this.sync.spans ?? []), [next, from], [this.sync.from, Infinity]]);
            this.sync = { ...this.sync, from: spans.pop()![0], spans };
            from = next;
            await this.cache.save([], this.sync).catch(() => {});
            this.set(this.spansOf(this.sync));
          }
        }
      } finally {
        this.set({ loadingOlder: false });
      }
    }));
  }

  raw(id: string): Promise<Uint8Array> {
    return this.guard(async () => {
      let gz = await this.cache.raw(id).catch(() => undefined);
      if (!gz) gz = ((await getDocFromServer(this.at('files', id))).get('gz') as Bytes | undefined)?.toUint8Array();
      if (!gz?.length) throw new StoreError('unknown');
      return unpack(gz);
    });
  }

  /** 두 사람이 동시에 바꾸면 한쪽은 규칙에 막힌다. 그때는 최신 상태를 다시 보고 한 번 더 판단한다. */
  private transact<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.guard(async () => {
      try { return await runTransaction(this.db, work); } catch (e) {
        if (problemOf(e) !== 'denied') throw e;
        return await runTransaction(this.db, work);
      }
    });
  }

  protected commitFile(id: string, t: number, parsed: Parsed, name: string, gz: Uint8Array, on: boolean): Promise<CommitStatus> {
    return this.transact(async (tx): Promise<CommitStatus> => {
      const file = this.at('files', id), lock = this.at('locks', stamp(t));
      const [old, holder] = await Promise.all([tx.get(file), tx.get(lock)]);
      if (on && holder.exists()) return holder.get('id') === id ? 'duplicate' : 'conflict';
      const kept = old.exists() && (old.get('gz') as Bytes).toUint8Array().length > 0;
      if (kept && !on) return 'duplicate';
      if (kept) tx.update(file, { on: true, rev: serverTimestamp() });
      else {
        tx.set(file, {
          t: stamp(t), h: parsed.hash, n: parsed.sheet.names.length, f: name, gz: Bytes.fromUint8Array(gz), on, up: serverTimestamp(), rev: serverTimestamp(),
        });
      }
      if (on) tx.set(lock, { id });
      return kept ? 'restored' : 'saved';
    });
  }

  protected switchFile(id: string, t: number, on: boolean, force = false): Promise<boolean> {
    return this.transact(async (tx) => {
      if (!on && !force) await this.checkArchived(tx, t);
      const file = this.at('files', id), lock = this.at('locks', stamp(t));
      const [now, holder] = await Promise.all([tx.get(file), tx.get(lock)]);
      if (!now.exists() || now.get('on') === on) return true; // 다른 사람이 먼저 했다
      if (on && (holder.exists() || !(now.get('gz') as Bytes).toUint8Array().length)) return false;
      tx.update(file, { on, rev: serverTimestamp() });
      if (on) tx.set(lock, { id });
      else tx.delete(lock);
      return true;
    });
  }

  /** 지우는 바로 그 순간에 다른 사람이 마감했더라도 지워지지 않게 저장소의 시즌 구분을 함께 확인한다. */
  private async checkArchived(tx: Transaction, t: number): Promise<void> {
    const settings = await tx.get(this.at('meta', 'settings'));
    this.refuseArchived(settings.exists() ? String(settings.get('json')) : undefined, t);
  }

  protected emptyFile(id: string): Promise<void> {
    return this.transact(async (tx) => {
      await this.checkArchived(tx, this.entry(id).t);
      const file = this.at('files', id), now = await tx.get(file);
      if (now.exists() && !now.get('on') && (now.get('gz') as Bytes).toUint8Array().length) {
        tx.update(file, { gz: Bytes.fromUint8Array(new Uint8Array()), rev: serverTimestamp() });
      }
    });
  }

  protected updateMeta(name: MetaName, change: (json?: string) => string | null): Promise<void> {
    return this.transact(async (tx) => {
      const ref = this.at('meta', name), old = await tx.get(ref);
      const json = change(old.exists() ? String(old.get('json')) : undefined);
      if (json === null) return;
      if (json.length > 500_000) throw new StoreError('full');
      tx.set(ref, { json, rev: serverTimestamp() });
    });
  }
}
