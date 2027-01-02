import { useId } from 'react';
const metals = [
  ['#fff5a1', '#ffcc3d', '#e69a05', '#89510b'],
  ['#f7faff', '#cbd5e7', '#97a4ba', '#455674'],
  ['#ffe1bd', '#f2ab71', '#cd7239', '#833c20'],
] as const;
export function Badge({ place }: { place: number | null }) {
  const rim = useId(),
    metal = useId();
  if (!place || place > 3) return <span className="plain-rank">{place ?? '—'}</span>;
  const [light, mid, edge, ink] = metals[place - 1]!;
  return (
    <svg className="medal" viewBox="0 0 44 52" aria-label={place + '-е место'} role="img">
      <defs>
        <linearGradient id={rim} x2="0.6" y2="1">
          <stop stopColor={edge} />
          <stop offset=".34" stopColor={light} />
          <stop offset=".6" stopColor={mid} />
          <stop offset="1" stopColor={edge} />
        </linearGradient>
        <linearGradient id={metal} x1=".25" x2=".85" y1="0" y2="1">
          <stop stopColor={light} />
          <stop offset=".54" stopColor={mid} />
          <stop offset="1" stopColor={edge} />
        </linearGradient>
      </defs>
      <g stroke="none">
        <path fill="var(--ribbon-dark, #5d30c6)" d="M3 2Q2 0 5 0H16Q17 0 18 2L29 19H14Z" />
        <path fill="var(--ribbon, #9064f1)" d="M41 2Q42 0 39 0H28Q27 0 26 2L15 19H30Z" />
        <path opacity=".52" fill="#fff" d="M7 0h2l9 14h-2zm28 0h2l-9 14h-2z" />
        <circle cx="22" cy="32" r="19.5" fill={edge} />
        <circle cx="22" cy="31" r="19" fill={`url(#${rim})`} />
        <circle cx="22" cy="31" r="16.6" fill={edge} />
        <circle cx="22" cy="31.35" r="15.5" fill={`url(#${metal})`} />
        <path
          d="M8 27a14.8 14.8 0 0 1 16-10"
          stroke="white"
          strokeWidth="1.3"
          fill="none"
          opacity=".65"
        />
        <text
          x="22"
          y="37.6"
          fontSize="20.5"
          textAnchor="middle"
          fontFamily="Inter,sans-serif"
          fontWeight="700"
          fill={ink}
        >
          {place}
        </text>
        <path
          fill={ink}
          opacity=".78"
          d="M18 40h2.8l1.2 1.2 1.2-1.2H26l-1 1.1h-1.2l-.6.6.6.6H25l1 1.1h-2.8L22 42.2l-1.2 1.2H18l1-1.1h1.2l.6-.6-.6-.6H19z"
        />
      </g>
    </svg>
  );
}
export function Points({ value }: { value: number | undefined }) {
  return value === undefined ? (
    <>—</>
  ) : (
    <span className="points">
      <svg viewBox="0 0 8 10" aria-hidden="true">
        <path
          stroke="none"
          fillRule="evenodd"
          fill="currentColor"
          d="M4 1C6.20893 1.00011 8 2.79105 8 5C7.99989 7.20886 6.20886 8.99989 4 9C1.79105 9 0.000113256 7.20893 0 5C0 2.79098 1.79098 1 4 1ZM2.00977 4.26074H2.89355C2.92639 4.26081 2.95822 4.2749 2.98145 4.2998L3.63281 4.99902L2.98145 5.69824C2.95822 5.72315 2.92639 5.73724 2.89355 5.7373H2.00977L1.25391 6.52637H3.15527C3.25401 6.52637 3.34913 6.48406 3.41895 6.40918L4.00684 5.77734L4.5957 6.40918C4.6654 6.48383 4.7599 6.52624 4.8584 6.52637H6.75L6.01465 5.7373H5.12109C5.08818 5.7373 5.05648 5.7232 5.0332 5.69824L4.38086 4.99902L5.0332 4.2998C5.05647 4.27491 5.08822 4.26074 5.12109 4.26074H6.01465L6.75 3.47266H4.8584C4.75982 3.47278 4.66542 3.51507 4.5957 3.58984L4.00684 4.2207L3.41895 3.58984C3.34913 3.51496 3.25401 3.47266 3.15527 3.47266H1.25391L2.00977 4.26074Z"
        />
      </svg>
      {value}
    </span>
  );
}
export function Chevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </svg>
  );
}
