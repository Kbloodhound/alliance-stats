/** 엑셀에서 안전하게 열리는 CSV를 만든다. */
export type Cell = string | number | boolean | null | undefined;

/** =, +, -, @ 로 시작하는 글자는 엑셀이 수식으로 실행할 수 있어 앞에 '를 붙인다. */
export const safeCell = (s: string) => (/^ *[=+\-@\t\r\n]/.test(s) ? `'${s}` : s);

export function toCsv(header: string[], rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
    if (typeof v !== 'string') return String(v);
    const s = safeCell(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  // 맨 앞의 BOM이 있어야 엑셀에서 한글이 깨지지 않는다.
  return '\ufeff' + [header, ...rows].map((r) => r.map(cell).join(',') + '\n').join('');
}

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
