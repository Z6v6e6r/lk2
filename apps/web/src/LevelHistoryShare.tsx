import { useEffect, useState } from 'react';
import {
  compact,
  contributions,
  countLabel,
  goal,
  period,
  series,
  signed,
  units,
  type Change,
} from './level-history-model.js';
import court from './level-court.webp';

async function renderCard(latest: Change, rows: Change[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const img = new Image();
  img.src = court;
  await img.decode().catch(() => undefined);
  const text = (
    s: string,
    x: number,
    y: number,
    size: number,
    color: string,
    maxWidth: number,
    weight = 700,
  ) => {
    ctx.font = `${weight} ${size}px Inter, Arial, sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(s, x, y, maxWidth);
  };
  ctx.fillStyle = '#f7f6fb';
  ctx.fillRect(0, 0, 1080, 1080);
  ctx.fillStyle = '#6538bf';
  ctx.fillRect(0, 0, 1080, 435);
  if (img.naturalWidth) ctx.drawImage(img, -155, 0, 1305, 435);
  const shade = ctx.createLinearGradient(0, 0, 840, 0);
  shade.addColorStop(0, 'rgba(39,9,94,.76)');
  shade.addColorStop(1, 'rgba(54,0,160,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 1080, 435);
  text('PadlHub', 60, 90, 46, 'white', 400);
  text(latest.levelLabel, 52, 272, 140, '#dfff66', 220);
  text(compact(units(latest.levelValue), 2), 315, 272, 140, 'white', 360);
  const next = goal(latest);
  text(
    next ? 'До уровня ' + next.label + ' — ' + compact(next.gap, 2) : 'Высшая категория',
    60,
    369,
    42,
    'white',
    580,
    400,
  );
  const { total } = contributions(rows);
  text(
    total === null ? 'Начальный уровень' : signed(total) + '   ·   ' + countLabel(rows.length),
    60,
    550,
    60,
    total === null || total === 0 ? '#20202a' : total > 0 ? '#108058' : '#bc3742',
    960,
  );
  const { lo, hi, base, limit, points, values } = series(rows);
  const x = (i: number) => (values.length === 1 ? 492 : 68 + (i * 779) / (values.length - 1));
  const y = (v: number) => 630 + ((hi - v) / (hi - lo)) * 275;
  if (limit) {
    ctx.strokeStyle = '#8c70ce';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.moveTo(67, y(limit.value));
    ctx.lineTo(852, y(limit.value));
    ctx.stroke();
    ctx.setLineDash([]);
    text(
      limit.label + ' · ' + compact(limit.value, 2),
      870,
      y(limit.value) + 10,
      34,
      '#7148cf',
      180,
    );
  }
  ctx.strokeStyle = '#754cde';
  ctx.lineWidth = 9;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  values.forEach((v, i) => {
    if (i === 0 || !points[i - Number(base !== null)]?.connected) ctx.moveTo(x(i), y(v));
    else ctx.lineTo(x(i), y(v));
  });
  ctx.stroke();
  values.forEach((v, i) => {
    ctx.beginPath();
    ctx.arc(x(i), y(v), i === values.length - 1 ? 18 : 12, 0, 2 * Math.PI);
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 5;
    ctx.fillStyle = '#754cde';
    ctx.fill();
    ctx.stroke();
  });
  text(period(rows), 60, 1010, 38, '#565660', 965, 400);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNG unavailable'))),
      'image/png',
    ),
  );
}

function sharePayload(blob: Blob): ShareData | null {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function')
    return null;
  try {
    const data = { files: [new File([blob], 'PadlHub-Level.png', { type: 'image/png' })] };
    return navigator.canShare(data) ? data : null;
  } catch {
    // Embedded browsers may block file sharing while still allowing downloads.
    return null;
  }
}

export function LevelHistoryShare({ latest, rows }: { latest: Change; rows: Change[] }) {
  const [card, setCard] = useState<{ url: string; data: ShareData | null }>();
  const [failed, setFailed] = useState(false);
  const [downloadOnly, setDownloadOnly] = useState(false);
  useEffect(() => {
    let stopped = false;
    let url: string | undefined;
    void renderCard(latest, rows)
      .then((blob) => {
        if (stopped) return;
        url = URL.createObjectURL(blob);
        setCard({ url, data: sharePayload(blob) });
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [latest, rows]);
  if (failed) return <p role="alert">Не удалось создать карточку. Попробуйте ещё раз.</p>;
  if (!card) return <p role="status">Готовим карточку…</p>;
  const share = async () => {
    if (!card.data) return;
    try {
      await navigator.share(card.data);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setDownloadOnly(true);
    }
  };
  return (
    <>
      <img
        className="lh-share-image"
        alt="Карточка с уровнем и динамикой рейтинга"
        src={card.url}
      />
      {card.data && !downloadOnly && (
        <button type="button" className="lh-action" onClick={() => void share()}>
          Поделиться
        </button>
      )}
      {downloadOnly && <p role="status">Отправка недоступна. Сохраните карточку на устройство.</p>}
      <a className="lh-action" href={card.url} download="PadlHub-Level.png">
        Сохранить PNG
      </a>
    </>
  );
}
