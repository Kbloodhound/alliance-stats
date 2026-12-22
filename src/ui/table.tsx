/** 제목을 눌러 정렬하고, 엑셀용으로 내려받을 수 있는 표 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { compareText } from '../core/parse';
import { type Cell, download, toCsv } from '../core/export';

export interface Column<T> {
  key: string;
  title: string;
  /** 정렬과 내려받기에 쓰는 값 */
  value: (row: T) => Cell;
  show?: (row: T) => ComponentChildren;
  /** 이름처럼 옆으로 밀어도 남아 있을 칸 */
  fixed?: boolean;
  wide?: boolean;
  noSort?: boolean;
  noSave?: boolean;
}

export function Table<T>({ columns, rows, file, first, desc = true, rowKey, limit = 50, before }: {
  columns: Column<T>[]; rows: T[]; file?: string; first?: string; desc?: boolean; rowKey: (row: T) => string; limit?: number;
  /** 각 줄 맨 앞(체크 칸) */
  before?: (row: T) => ComponentChildren;
}) {
  const [sort, setSort] = useState<[string, boolean] | null>(first ? [first, desc] : null);
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort?.[0]);
    if (!column) return rows;
    const sign = sort![1] ? -1 : 1;
    const missing = (v: Cell) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
    return rows.map((row) => ({ row, v: column.value(row) })).sort((a, b) => {
      if (missing(a.v) || missing(b.v)) return Number(missing(a.v)) - Number(missing(b.v)); // 빈칸은 항상 아래
      return sign * (typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : compareText(String(a.v), String(b.v)));
    }).map((x) => x.row);
  }, [rows, columns, sort?.[0], sort?.[1]]);
  const press = (c: Column<T>) => {
    const numeric = rows.some((r) => typeof c.value(r) === 'number');
    setSort(sort?.[0] === c.key ? [c.key, !sort[1]] : [c.key, numeric]);
  };
  const shown = all ? sorted : sorted.slice(0, limit);
  return (
    <div class="table">
      <div class="scroll" tabIndex={0} role="region" aria-label="표(옆으로 밀어 볼 수 있어요)">
        <table>
          <thead><tr>
            {before && <th class="check"><span class="sr">비교</span></th>}
            {columns.map((c) => (
              <th key={c.key} class={`${c.fixed ? 'fixed ' : ''}${c.wide ? 'wide' : ''}`} aria-sort={sort?.[0] === c.key ? (sort[1] ? 'descending' : 'ascending') : undefined}>
                {c.noSort ? c.title : <button type="button" onClick={() => press(c)}>{c.title}<i aria-hidden="true">{sort?.[0] === c.key ? (sort[1] ? ' ▼' : ' ▲') : ' ↕'}</i></button>}
              </th>
            ))}
          </tr></thead>
          <tbody>{shown.map((row) => (
            <tr key={rowKey(row)}>
              {before && <td class="check">{before(row)}</td>}
              {columns.map((c) => {
                const v = c.value(row);
                return <td key={c.key} class={`${c.fixed ? 'fixed ' : ''}${typeof v === 'number' ? 'num ' : ''}${c.wide ? 'wide' : ''}`}>{c.show ? c.show(row) : v ?? ''}</td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div class="table-foot">
        {sorted.length > limit && <button type="button" onClick={() => setAll(!all)}>{all ? '접기' : `${sorted.length}명 모두 보기`}</button>}
        {file && rows.length > 0 && (
          <button type="button" class="quiet" onClick={() => {
            const saved = columns.filter((c) => !c.noSave);
            download(`${file}.csv`, toCsv(saved.map((c) => c.title), sorted.map((r) => saved.map((c) => c.value(r)))), 'text/csv;charset=utf-8');
          }}><span aria-hidden="true">⬇ </span>엑셀용 파일로 받기</button>
        )}
      </div>
    </div>
  );
}
