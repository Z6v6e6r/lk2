export const skins = [
  { id: 'classic', label: 'Классический' },
  { id: 'padlhub', label: 'Падлхаб' },
] as const;

export const accents = [
  { id: 'violet', label: 'Фиолетовый', color: '#7035ee' },
  { id: 'blue', label: 'Синий', color: '#205bdb' },
  { id: 'teal', label: 'Бирюзовый', color: '#00796e' },
  { id: 'orange', label: 'Оранжевый', color: '#bc480e' },
  { id: 'pink', label: 'Малиновый', color: '#bd2467' },
  { id: 'graphite', label: 'Графитовый', color: '#414760' },
] as const;

export interface Appearance {
  skin: (typeof skins)[number]['id'];
  accent: (typeof accents)[number]['id'];
}

const key = 'lk2:appearance:v1';
export const defaultAppearance: Appearance = { skin: 'classic', accent: 'violet' };

function applyAppearance(value: Appearance): void {
  const root = document.documentElement;
  root.dataset.skin = value.skin;
  root.dataset.accent = value.accent;
  root.style.setProperty(
    '--app-accent',
    (accents.find((a) => a.id === value.accent) ?? accents[0]).color,
  );
}

export function currentAppearance(): Appearance {
  const { skin, accent } = document.documentElement.dataset;
  return {
    skin: skins.find((s) => s.id === skin)?.id ?? defaultAppearance.skin,
    accent: accents.find((a) => a.id === accent)?.id ?? defaultAppearance.accent,
  };
}

export function restoreAppearance(): void {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (saved && typeof saved === 'object' && 'skin' in saved && 'accent' in saved) {
      const skin = skins.find((s) => s.id === saved.skin);
      const accent = accents.find((a) => a.id === saved.accent);
      if (skin && accent) {
        applyAppearance({ skin: skin.id, accent: accent.id });
        return;
      }
    }
  } catch {
    // A blocked or malformed preference must not prevent startup.
  }
  applyAppearance(defaultAppearance);
}

export function saveAppearance(value: Appearance): boolean {
  applyAppearance(value);
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
