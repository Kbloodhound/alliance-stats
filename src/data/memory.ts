/** 체험용 창고. 이 창을 닫거나 새로고침하면 모두 사라진다. */
import type { Snapshot } from '../core/analysis';
import { demoCsv } from '../core/demo';
import type { Parsed } from '../core/parse';
import { nowKst } from '../core/time';
import { type CommitStatus, type FileEntry, fileId, type MetaName, readMeta, Store, unpack } from './store';

export class MemoryStore extends Store {
  readonly demo = true;
  private packed = new Map<string, Uint8Array>();
  private meta: Partial<Record<MetaName, string>> = {};

  constructor(private seed: Snapshot[] = []) { super(); }

  async start(): Promise<void> {
    const files = this.seed.map(({ t, sheet }, i): FileEntry => {
      const hash = i.toString(16).padStart(64, '0');
      return { id: fileId(t, hash), t, hash, people: sheet.names.length, name: '체험용 가상 자료.csv', on: true, uploadedAt: t, changedAt: t, empty: false, sheet };
    });
    this.set({ phase: 'ready', online: true, files });
  }
  async ensureFrom(): Promise<void> { /* 이미 모두 갖고 있다 */ }
  async raw(id: string): Promise<Uint8Array> {
    const gz = this.packed.get(id);
    return gz ? unpack(gz) : new TextEncoder().encode(demoCsv(this.entry(id).sheet!));
  }
  private patch(id: string, change: Partial<FileEntry>): void {
    this.set({ files: this.state.files.map((f) => (f.id === id ? { ...f, ...change, changedAt: nowKst() } : f)) });
  }
  protected async commitFile(id: string, t: number, parsed: Parsed, name: string, gz: Uint8Array, on: boolean): Promise<CommitStatus> {
    const holder = this.state.files.find((f) => f.on && f.t === t), old = this.state.files.find((f) => f.id === id);
    if (on && holder) return holder.id === id ? 'duplicate' : 'conflict';
    if (old && !old.empty) {
      if (!on) return 'duplicate';
      this.patch(id, { on: true });
      return 'restored';
    }
    this.packed.set(id, gz);
    const now = nowKst();
    const entry: FileEntry = { id, t, hash: parsed.hash, people: parsed.sheet.names.length, name, on, uploadedAt: now, changedAt: now, empty: false, sheet: parsed.sheet };
    this.set({ files: [...this.state.files.filter((f) => f.id !== id), entry].sort((a, b) => a.t - b.t) });
    return 'saved';
  }
  protected async switchFile(id: string, t: number, on: boolean): Promise<boolean> {
    if (on && this.state.files.some((f) => f.on && f.t === t && f.id !== id)) return false;
    this.patch(id, { on });
    return true;
  }
  protected async emptyFile(id: string): Promise<void> {
    if (!this.entry(id).on) this.patch(id, { empty: true, sheet: undefined });
  }
  protected async updateMeta(name: MetaName, change: (json?: string) => string): Promise<void> {
    const text = this.meta[name] = change(this.meta[name]);
    this.set({ [name]: readMeta[name](text) });
  }
}
