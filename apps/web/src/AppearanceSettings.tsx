import { useState } from 'react';
import {
  accents,
  currentAppearance,
  defaultAppearance,
  saveAppearance,
  skins,
  type Appearance,
} from './appearance.js';
import './AppearanceSettings.css';

export function AppearanceSettings(): React.JSX.Element {
  const [value, setValue] = useState(currentAppearance);
  const [temporary, setTemporary] = useState(false);

  function choose(next: Appearance): void {
    setValue(next);
    setTemporary(!saveAppearance(next));
  }

  return (
    <section className="appearance" aria-labelledby="appearance-title">
      <header>
        <h3 id="appearance-title">Оформление</h3>
        <button type="button" onClick={() => choose(defaultAppearance)}>
          Сбросить
        </button>
      </header>
      <fieldset>
        <legend>Скин главной</legend>
        <div className="appearance-skins">
          {skins.map(({ id, label }) => (
            <label key={id}>
              <input
                type="radio"
                name="home-skin"
                checked={value.skin === id}
                onChange={() => choose({ ...value, skin: id })}
              />
              <span className="appearance-preview" data-preview={id} aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
                <span />
              </span>
              <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Акцентный цвет</legend>
        <div className="appearance-colors">
          {accents.map(({ id, label, color }) => (
            <label key={id} title={label}>
              <input
                type="radio"
                name="app-accent"
                aria-label={label}
                checked={value.accent === id}
                onChange={() => choose({ ...value, accent: id })}
              />
              <span style={{ backgroundColor: color }} aria-hidden="true" />
            </label>
          ))}
        </div>
      </fieldset>
      <p role="status">
        {temporary
          ? 'Не удалось сохранить выбор. Он действует до перезагрузки страницы.'
          : 'Настройки сохраняются на этом устройстве.'}
      </p>
    </section>
  );
}
