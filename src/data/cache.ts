/** 받은 파일을 이 기기에 보관해 다음 접속 때 다시 받지 않게 한다. 보관할 수 없는 브라우저에서는 메모리만 쓴다. */
import type { Span } from './spans';
import type { FileEntry } from './store';

export interface Sync {
  /** 여기까지의 변경을 받았다(서버 시각: 초, 나노초) */
  cursor: [number, number];
  /** cursor가 마지막으로 바뀐 때와, 그 뒤 서버와 마지막으로 맞춰 본 때(이 기기의 시계) */
  cursorAt: number;
  checkedAt: number;
  from: number;
  /** from보다 앞에서 따로 받아 둔 때(지난 시즌을 골라 본 경우). 옛 보관분에는 없다. */
  spans?: Span[];
  /** 저장소에 있는 가장 오래된 자료의 시각 */
  first: number;
}
export interface CachedFile { entry: FileEntry; gz: Uint8Array }

export interface Cache {
  load(): Promise<{ files: FileEntry[]; sync?: Sync; meta: Record<string, string> }>;
  /** 파일과 받은 위치를 함께 적는다. 중간에 닫혀도 위치만 앞서 나가는 일이 없다. */
  save(files: CachedFile[], sync?: Sync): Promise<void>;
  saveMeta(meta: Record<string, string>): Promise<void>;
  raw(id: string): Promise<Uint8Array | undefined>;
}

const done = (tx: IDBTransaction) => new Promise<void>((ok, fail) => {
  tx.oncomplete = () => ok();
  tx.onerror = tx.onabort = () => fail(tx.error);
});
const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
});

class IdbCache implements Cache {
  constructor(private db: IDBDatabase) {}
  async load() {
    const tx = this.db.transaction(['files', 'state']);
    const [files, sync, meta] = await Promise.all([
      ask(tx.objectStore('files').getAll() as IDBRequest<FileEntry[]>), ask(tx.objectStore('state').get('sync') as IDBRequest<Sync | undefined>),
      ask(tx.objectStore('state').get('meta') as IDBRequest<Record<string, string> | undefined>),
    ]);
    return { files, sync, meta: meta ?? {} };
  }
  async save(files: CachedFile[], sync?: Sync) {
    const tx = this.db.transaction(['files', 'raw', 'state'], 'readwrite');
    for (const { entry, gz } of files) {
      tx.objectStore('files').put(entry, entry.id);
      tx.objectStore('raw').put(gz, entry.id);
    }
    if (sync) tx.objectStore('state').put(sync, 'sync');
    await done(tx);
  }
  async saveMeta(meta: Record<string, string>) {
    const tx = this.db.transaction('state', 'readwrite');
    tx.objectStore('state').put(meta, 'meta');
    await done(tx);
  }
  raw(id: string) {
    return ask(this.db.transaction('raw').objectStore('raw').get(id) as IDBRequest<Uint8Array | undefined>);
  }
}

class MemoryCache implements Cache {
  private packed = new Map<string, Uint8Array>();
  async load() { return { files: [], meta: {} }; }
  async save(files: CachedFile[]) { for (const f of files) this.packed.set(f.entry.id, f.gz); }
  async saveMeta() { /* 메모리에는 state가 이미 있다 */ }
  async raw(id: string) { return this.packed.get(id); }
}

/** 보관 형식이 바뀌면 올린다. 옛 보관분은 지우고 다시 받는다. */
const VERSION = 1;

export async function openCache(name: string): Promise<Cache> {
  try {
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = () => {
      for (const s of [...request.result.objectStoreNames]) request.result.deleteObjectStore(s);
      for (const s of ['files', 'raw', 'state']) request.result.createObjectStore(s);
    };
    const db = await ask(request);
    db.onversionchange = () => db.close();
    return new IdbCache(db);
  } catch {
    return new MemoryCache();
  }
}
