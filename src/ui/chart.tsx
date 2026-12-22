/** 그래프(SVG). 색만으로 구분하지 않게 이름표, 선 모양, 표시(▲▼)를 함께 쓴다. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Period, Verdict } from '../core/analysis';
import { DAY, dayStart, fmtTime, HOUR, monthStart, shortDay, WEEKDAYS, weekday } from '../core/time';
import { num } from './words';

export function useWidth(): [{ current: HTMLDivElement | null }, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    setWidth(el.clientWidth);
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width];
}

function niceTop(max: number): number {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((k) => k * p >= max)! * p;
}

/** 폭에 맞춰 겹치지 않을 만큼만 날짜·시각 눈금을 놓는다. */
export function timeTicks(a: number, b: number, width: number): [number, string][] {
  const room = Math.max(Math.floor(width / 62), 2), span = b - a;
  const step = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR].find((s) => span / s <= room);
  if (step && span <= 3 * DAY) {
    const ticks: [number, string][] = [];
    for (let t = Math.ceil(a / step) * step; t <= b; t += step) ticks.push([t, t === dayStart(t) ? shortDay(t) : fmtTime(t)]);
    return ticks;
  }
  const days = [1, 2, 3, 4, 7, 14].find((d) => span / DAY / d <= room);
  const ticks: [number, string][] = [];
  if (days) {
    const first = days === 7 || days === 14 ? dayStart(a) + ((7 - weekday(a)) % 7) * DAY : Math.ceil(a / DAY) * DAY;
    for (let t = first; t <= b; t += days * DAY) ticks.push([t, days === 1 && room > span / DAY * 1.2 ? `${shortDay(t)}(${WEEKDAYS[weekday(t)]})` : shortDay(t)]);
  } else {
    const months = Math.ceil(span / DAY / 30 / room);
    for (let k = 0; monthStart(a, k) <= b; k += months) if (monthStart(a, k) >= a) ticks.push([monthStart(a, k), `${new Date(monthStart(a, k)).getUTCMonth() + 1}월`]);
  }
  return ticks;
}

function Frame({ width, height, top, ticks, x, children }: { width: number; height: number; top: number; ticks: [number, string][]; x: (t: number) => number; children: ComponentChildren }) {
  const base = height - 24;
  return (
    <svg width={width} height={height} aria-hidden="true">
      {[0.5, 1].map((k) => (
        <g key={k}>
          <line class="grid" x1={0} x2={width} y1={14 + (base - 14) * (1 - k)} y2={14 + (base - 14) * (1 - k)} />
          <text class="tick" x={2} y={14 + (base - 14) * (1 - k) - 3}>{num(top * k)}</text>
        </g>
      ))}
      <line class="axis" x1={0} x2={width} y1={base} y2={base} />
      {ticks.map(([t, text]) => <text key={t} class="tick" x={Math.min(Math.max(x(t), 18), width - 18)} y={height - 7} text-anchor="middle">{text}</text>)}
      {children}
    </svg>
  );
}

function Tip({ at, width, children }: { at: number; width: number; children: ComponentChildren }) {
  return <div class="tip" style={at > width / 2 ? { right: `${width - at + 12}px` } : { left: `${at + 12}px` }}>{children}</div>;
}

/**
 * 시간 흐름 막대. 누르면 그 기간을 골라 보고, 끌면 끌어 놓은 만큼으로 기간을 바꾼다.
 */
export function Timeline({ start, end, periods, values, partial, estimated, selected, label, onSelect, onRange, times }: {
  start: number; end: number; periods: Period[]; values: number[]; partial: boolean[]; estimated: boolean[]; selected: number; label: (i: number) => string;
  onSelect: (i: number) => void; onRange: (a: number, b: number) => void;
  /** 끌었을 때 달라붙을 파일 시각들 */
  times: number[];
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const down = useRef<number | null>(null);
  const height = 150, base = height - 24, top = niceTop(Math.max(...values.filter(Number.isFinite), 0));
  const x = (t: number) => ((t - start) / (end - start)) * width;
  const y = (v: number) => base - (v / top) * (base - 14);
  const near = (px: number) => {
    const t = start + (px / width) * (end - start);
    return times.reduce((best, s) => (Math.abs(s - t) < Math.abs(best - t) ? s : best), times[0]);
  };
  const find = (px: number) => {
    const t = start + (px / width) * (end - start);
    return periods.findIndex((p) => p.start <= t && p.end > t);
  };
  const px = (e: PointerEvent) => Math.min(Math.max(e.clientX - ref.current!.getBoundingClientRect().left, 0), width);
  const range = drag && [near(Math.min(...drag)), near(Math.max(...drag))];
  return (
    <div class="chart timeline" ref={ref} tabIndex={0} role="group" data-testid="timeline"
      aria-label={`시간 흐름 막대. 왼쪽·오른쪽 화살표로 기간을 옮겨요. ${periods[selected] ? `지금은 ${label(selected)}` : ''}`}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (!step || !periods[selected + step]) return;
        e.preventDefault();
        onSelect(selected + step);
      }}
      onPointerDown={(e) => { if (e.button === 0) { down.current = px(e); e.currentTarget.setPointerCapture(e.pointerId); } }}
      onPointerMove={(e) => {
        const at = px(e);
        if (down.current !== null && Math.abs(at - down.current) > 10) { setDrag([down.current, at]); setHover(null); }
        else if (!drag) setHover(find(at));
      }}
      onPointerUp={(e) => {
        const at = px(e);
        if (range && range[1] > range[0]) onRange(range[0], range[1]);
        else if (!drag && down.current !== null && find(at) >= 0) onSelect(find(at));
        down.current = null;
        setDrag(null);
      }}
      onPointerCancel={() => { down.current = null; setDrag(null); }}
      onPointerLeave={() => setHover(null)}>
      {width > 0 && (
        <Frame width={width} height={height} top={top} ticks={timeTicks(start, end, width)} x={x}>
          <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" class="hatch-bg" /><line x1="0" y1="0" x2="0" y2="6" class="hatch-line" /></pattern></defs>
          {periods.map((p, i) => {
            const a = x(p.start), w = Math.max(x(p.end) - a - (x(p.end) - a > 5 ? 2 : 0.5), 1), v = Number.isFinite(values[i]) ? values[i] : 0;
            const h = Math.max(base - y(v), 2), r = Math.min(4, w / 2, h);
            return (
              <g key={i} class={`bar${i === selected ? ' on' : ''}${i === hover ? ' hover' : ''}`}>
                {i === selected && <rect class="glow" x={a} y={6} width={w} height={base - 6} rx={4} />}
                <path d={`M${a},${base}v${-(h - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z`} fill={partial[i] ? 'url(#hatch)' : undefined} />
              </g>
            );
          })}
          {drag && <rect class="drag" x={Math.min(...drag)} width={Math.abs(drag[1] - drag[0])} y={0} height={base} />}
        </Frame>
      )}
      {hover !== null && hover >= 0 && !drag && (
        <Tip at={(x(periods[hover].start) + x(periods[hover].end)) / 2} width={width}>
          <b>{Number.isFinite(values[hover]) ? `시간당 ${num(values[hover])}` : '자료 없음'}</b><span>{label(hover)}</span>
          {partial[hover] && <span>아직 다 지나지 않은 기간</span>}{estimated[hover] && <span>앞뒤 파일로 나눠 계산한 추정값</span>}
        </Tip>
      )}
      {range && <div class="drag-label" aria-live="polite">{range[1] > range[0] ? `${shortDay(range[0])} ${fmtTime(range[0])} ~ ${shortDay(range[1])} ${fmtTime(range[1])}` : '조금 더 길게 끌어 주세요'}</div>}
    </div>
  );
}

export interface Line { name: string; color: string; dash?: string; values: number[]; marks?: Map<number, Verdict> }

/** 기간마다 값이 하나인 계단 그래프. 길이가 다른 기간도 실제 길이대로 보인다. */
export function StepChart({ title, periods, lines, height = 190, unit = '시간당', labels }: { title: string; periods: Period[]; lines: Line[]; height?: number; unit?: string; labels: (i: number) => string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const start = periods[0].start, end = periods[periods.length - 1].end, base = height - 24;
  const top = useMemo(() => niceTop(Math.max(...lines.flatMap((l) => l.values.filter(Number.isFinite)), 0)), [lines]);
  const x = (t: number) => ((t - start) / (end - start)) * width, y = (v: number) => base - (v / top) * (base - 14);
  const path = (values: number[]) => values.map((v, i) => {
    if (!Number.isFinite(v)) return '';
    const joined = i > 0 && Number.isFinite(values[i - 1]) && periods[i - 1].end === periods[i].start;
    return `${joined ? 'L' : 'M'}${x(periods[i].start).toFixed(1)},${y(v).toFixed(1)}L${x(periods[i].end).toFixed(1)},${y(v).toFixed(1)}`;
  }).join('');
  const middle = (i: number) => (x(periods[i].start) + x(periods[i].end)) / 2;
  const step = (d: number) => setHover((h) => Math.min(Math.max((h ?? periods.length - 1) + d, 0), periods.length - 1));
  return (
    <figure>
      <figcaption>{title}</figcaption>
      <div class="chart" ref={ref} tabIndex={0} role="group" aria-label={`${title} 그래프. 화살표로 값을 볼 수 있어요.`}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); } if (e.key === 'ArrowRight') { e.preventDefault(); step(1); } }}
        onBlur={() => setHover(null)}
        onPointerMove={(e) => {
          const t = start + ((e.clientX - ref.current!.getBoundingClientRect().left) / width) * (end - start);
          const i = periods.findIndex((p) => p.start <= t && p.end >= t);
          setHover(i < 0 ? null : i);
        }} onPointerLeave={() => setHover(null)}>
        {width > 0 && (
          <Frame width={width} height={height} top={top} ticks={timeTicks(start, end, width)} x={x}>
            {hover !== null && <line class="cross" x1={middle(hover)} x2={middle(hover)} y1={10} y2={base} />}
            {lines.map((l) => <path key={l.name} d={path(l.values)} fill="none" stroke={l.color} stroke-width={l.dash ? 1.5 : 2} stroke-dasharray={l.dash} stroke-linejoin="round" />)}
            {lines.flatMap((l) => [...(l.marks ?? [])].map(([i, v]) => {
              const a = middle(i), b = Math.max(y(l.values[i]) + (v === 'surge' ? -9 : 9), 8), s = v === 'surge' ? 1 : -1;
              return <path key={`${l.name}${i}`} class="mark" fill={l.color} d={`M${a - 7},${b + 5 * s}L${a + 7},${b + 5 * s}L${a},${b - 6 * s}Z`} />;
            }))}
          </Frame>
        )}
        {hover !== null && (
          <Tip at={middle(hover)} width={width}>
            <span>{labels(hover)}</span>
            {lines.map((l) => <span key={l.name} class="key"><Key line={l} /><b>{num(l.values[hover])}</b> {l.name}{l.marks?.has(hover) && (l.marks.get(hover) === 'surge' ? ' ▲ 크게 늘었어요' : ' ▼ 크게 줄었어요')}</span>)}
            <small>{unit}</small>
          </Tip>
        )}
      </div>
    </figure>
  );
}
const Key = ({ line }: { line: Line }) => <svg width="20" height="8" aria-hidden="true"><line x1="0" x2="20" y1="4" y2="4" stroke={line.color} stroke-width="3" stroke-dasharray={line.dash} /></svg>;
export const Legend = ({ lines }: { lines: Line[] }) => <div class="legend">{lines.map((l) => <span key={l.name}><Key line={l} />{l.name}</span>)}</div>;

/** 가로로 이름, 길이로 값을 보여주는 막대 */
export function Bars({ title, items }: { title: string; items: { name: string; value: number; color?: string; note?: string }[] }) {
  const max = Math.max(...items.map((i) => i.value || 0), 1e-9);
  return (
    <figure>
      <figcaption>{title}</figcaption>
      <ul class="bars">{items.map((i) => (
        <li key={i.name}>
          <span class="bar-name">{i.name}{i.note && <small>{i.note}</small>}</span>
          <span class="bar-track"><i style={{ width: `${Math.max((i.value || 0) / max, 0.004) * 100}%`, background: i.color ?? 'var(--c1)' }} /></span>
          <span class="bar-value">{num(i.value)}</span>
        </li>
      ))}</ul>
    </figure>
  );
}

const DARK = '(prefers-color-scheme: dark)';
/** 밝은 화면과 어두운 화면에서 따로 고른 색 */
export function useColors(): { people: string[]; mute: string } {
  const [dark, setDark] = useState(() => matchMedia(DARK).matches);
  useEffect(() => {
    const m = matchMedia(DARK), f = () => setDark(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return dark
    ? { people: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'], mute: '#9c9c9c' }
    : { people: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'], mute: '#666666' };
}
