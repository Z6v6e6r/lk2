import type { ReactNode } from 'react';
import logo from './assets/padlhub-logo.svg';
import './RallyLoader.css';

function PadelBall() {
  return (
    <g className="rally-ball">
      <circle r="10" fill="#def436" stroke="#71850a" strokeOpacity=".25" />
      <path d="M-9 4Q4 10 9-4A10 10 0 0 1-9 4" fill="#758900" opacity=".32" />
      <path d="M-9-3Q-7-10 2-9Q-6-6-9-3" fill="white" opacity=".62" />
      <g className="rally-spin" fill="none" stroke="#fff" strokeWidth="1.5">
        <path d="M-7-7Q1 0-7 7M7-7Q-1 0 7 7" />
      </g>
    </g>
  );
}

function Court() {
  return (
    <svg className="rally-court" viewBox="0 0 240 140" aria-hidden="true" focusable="false">
      <rect x="14" y="16" width="212" height="108" rx="8" fill="var(--court)" />
      <g stroke="white" fill="none">
        <rect x="19" y="21" width="202" height="98" rx="4" strokeOpacity=".78" strokeWidth="1.7" />
        <path d="M49 21v98M191 21v98M49 70h142" strokeWidth="1.6" strokeOpacity=".68" />
        <path d="M120 21v98" strokeWidth="2.4" strokeDasharray="3 3" />
        <path d="M120 18v6M120 116v6" strokeWidth="4" strokeLinecap="round" />
        <path className="rally-glass" d="M15 39v62" />
        <path className="rally-glass rally-glass--right" d="M225 39v62" />
      </g>
      <g className="rally-travel">
        <ellipse className="rally-shadow" cy="5" rx="9" ry="5" fill="#151127" />
        <g className="rally-lift">
          <PadelBall />
        </g>
      </g>
    </svg>
  );
}

export function RallyLine({ label }: { label: string }) {
  return (
    <div className="rally-line" role="status" aria-label={label}>
      <svg className="rally-track" viewBox="0 0 176 64" aria-hidden="true" focusable="false">
        <path
          d="M10 31v17q0 5 5 5h146q5 0 5-5V31"
          stroke="currentColor"
          strokeOpacity=".34"
          strokeWidth="2"
          strokeLinecap="round"
          fill="none"
        />
        <g className="rally-slide">
          <ellipse className="rally-shadow" cy="53" rx="11" ry="2" fill="currentColor" />
          <g className="rally-hop">
            <PadelBall />
          </g>
        </g>
      </svg>
      <span>{label}</span>
    </div>
  );
}

function ProfilePlaceholder() {
  return (
    <div className="rally-placeholder" aria-hidden="true">
      <div className="rally-identity">
        <i />
        <div>
          <i />
          <i />
        </div>
      </div>
      <div className="rally-stats">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

interface RallyPageProps {
  id: string;
  label: string;
  variant?: 'start' | 'profile' | 'page';
  children?: ReactNode;
}

export function RallyPage({ id, label, variant = 'page', children }: RallyPageProps) {
  return (
    <main className={`rally-page rally-page--${variant}`} aria-labelledby={id}>
      {variant === 'profile' && <ProfilePlaceholder />}
      <div className="rally-center">
        {variant === 'start' && <img className="rally-logo" src={logo} alt="ПадлхАБ" />}
        <Court />
        <div role="status">
          <h1 id={id}>{label}</h1>
        </div>
        {children && <div className="rally-actions">{children}</div>}
      </div>
    </main>
  );
}
