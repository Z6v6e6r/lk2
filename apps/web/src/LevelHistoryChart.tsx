import { useEffect, useRef, useState } from 'react';
import {
  change,
  compact,
  date,
  format,
  names,
  series,
  signed,
  stamp,
  transition,
  units,
  type Change,
} from './level-history-model.js';

export function Delta({ value, exact = false }: { value: number | null; exact?: boolean }) {
  if (value === null) return null;
  return (
    <b className={value > 0 ? 'lh-gain' : value < 0 ? 'lh-loss' : ''}>{signed(value, exact)}</b>
  );
}
export function RatingMove({ row }: { row: Change }) {
  const before = row.previousValue,
    after = units(row.levelValue);
  const close = before !== null && compact(units(before)) === compact(after) && change(row) !== 0;
  const display = close ? format : compact;
  return (
    <span className="lh-move">
      {before !== null && (
        <>
          {display(units(before))}
          <i> → </i>
        </>
      )}
      {display(after)}
    </span>
  );
}
type Props = {
  rows: Change[];
  index: number;
  choose: (index: number) => void;
  show: (row: Change) => void;
};
export function LevelHistoryChart({ rows, index, choose, show }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(338);
  useEffect(() => {
    if (!holder.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);
  const { values, base, points, lo, hi, limit } = series(rows);
  const height = width > 425 ? 223 : 176;
  const end = width - (limit ? 72 : 48);
  const y = (value: number) => 15 + ((height - 49) * (hi - value)) / (hi - lo);
  const x = (i: number) =>
    values.length === 1 ? end / 2 + 10 : 22 + ((end - 22) * i) / (values.length - 1);
  const selected = rows[index]!,
    activeIndex = values.length - 1 - index,
    ox = x(activeIndex),
    oy = y(values[activeIndex]!);
  const ticks = Array.from({ length: 5 }, (_, i) => lo + (i * (hi - lo)) / 4);
  const labels = Math.min(values.length, Math.max(2, Math.floor((end - 22) / 54) + 1));
  const marks = Array.from({ length: labels }, (_, i) =>
    Math.round((i * (values.length - 1)) / Math.max(1, labels - 1)),
  );
  const path = values
    .map((v, i) => {
      const point = points[i - Number(base !== null)];
      return (i === 0 || !point?.connected ? 'M' : 'L') + x(i) + ' ' + y(v);
    })
    .join(' ');
  const left = x(Number(base !== null));
  return (
    <>
      <div className="lh-chart" ref={holder} style={{ height }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="График изменения уровня: дата по горизонтали, уровень по вертикали"
          aria-description="События расположены от ранних к последним с одинаковым шагом."
        >
          {ticks.map((v) =>
            limit && Math.abs(y(v) - y(limit.value)) < 17 ? null : (
              <g key={v}>
                <path d={`M22 ${y(v)}H${end + 8}`} stroke="var(--lh-line)" />
                <text x={width - 2} y={y(v) + 4} textAnchor="end">
                  {format(v, 2)}
                </text>
              </g>
            ),
          )}
          {limit && (
            <g>
              <path
                d={`M22 ${y(limit.value)}H${end + 8}`}
                stroke="var(--lh-purple)"
                strokeDasharray="5 5"
              />
              <text x={width - 2} y={y(limit.value) + 4} textAnchor="end" className="lh-threshold">
                {limit.label} · {format(limit.value, 2)}
              </text>
            </g>
          )}
          <path
            d={`M${ox} ${oy}V${height - 29}`}
            stroke="var(--lh-purple)"
            opacity=".55"
            strokeDasharray="2 4"
          />
          <path
            d={path}
            fill="none"
            stroke="var(--lh-purple)"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          {values.map((v, i) => (
            <circle
              key={i}
              cx={x(i)}
              cy={y(v)}
              r={4}
              fill="var(--lh-purple)"
              stroke="white"
              strokeWidth="1.5"
            />
          ))}
          <circle cx={ox} cy={oy} r="11" fill="var(--lh-purple)" opacity=".18" />
          <circle cx={ox} cy={oy} r="6.8" fill="var(--lh-purple)" stroke="white" strokeWidth="2" />
          {marks.map((i) => {
            const row = points[i - Number(base !== null)]?.row;
            const label = row ? stamp(row) : null;
            return (
              <text key={i} x={x(i)} y={height - 7} textAnchor="middle">
                {label ? label.day + ' ' + label.month : 'Старт'}
              </text>
            );
          })}
        </svg>
        {rows.length > 1 && (
          <input
            type="range"
            min={0}
            max={rows.length - 1}
            value={rows.length - 1 - index}
            aria-label="Выбрать изменение уровня"
            style={{ left: left - 1, width: end - left + 2 }}
            aria-valuetext={
              date(selected) +
              ', ' +
              names[selected.kind] +
              ', ' +
              format(units(selected.levelValue))
            }
            onChange={(event) => choose(rows.length - 1 - Number(event.target.value))}
          />
        )}
      </div>
      <div className="lh-readout">
        <button
          type="button"
          className="lh-step"
          disabled={index >= rows.length - 1}
          aria-label="Предыдущее событие"
          onClick={() => choose(index + 1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="lh-selected"
          onClick={() => show(selected)}
          aria-haspopup="dialog"
        >
          <span>
            {date(selected, false)} · {transition(selected) ?? names[selected.kind]}
          </span>
          <strong>
            <RatingMove row={selected} /> <Delta value={change(selected)} />
          </strong>
        </button>
        <button
          type="button"
          className="lh-step"
          disabled={index === 0}
          aria-label="Следующее событие"
          onClick={() => choose(index - 1)}
        >
          ›
        </button>
      </div>
    </>
  );
}
