import { useId, useState } from 'react';

import {
  parseGiftAmount,
  storefrontCustomAmountMinimumMinor,
} from '../../../packages/gift-certificates/src/storefront.js';
import styles from './GiftCardNominalStep.module.css';

export interface GiftCardNominalOption {
  readonly id: string;
  readonly amountMinor: number;
  readonly currency: 'RUB';
}

export interface GiftCardNominalStepProps {
  readonly denominations: readonly GiftCardNominalOption[];
  readonly value: string | null;
  readonly onChange: (denominationId: string) => void;
}

export function GiftPopupNominalStep(
  props: GiftCardNominalStepProps & {
    readonly disabled: boolean;
    readonly onCustom?: (amount: number | undefined) => void;
    readonly customAmount?: number | undefined;
  },
): React.JSX.Element {
  const selectorId = useId();
  const [custom, setCustom] = useState(false);
  const [enteredAmount, setEnteredAmount] = useState('');
  const invalid = custom && enteredAmount !== '' && !props.value && !props.customAmount;

  function applyEnteredAmount(value: string): void {
    setEnteredAmount(value);
    if (props.onCustom) return props.onCustom(parseGiftAmount(value));
    const minor = /^\d+(?:[.,]\d{1,2})?$/.test(value)
      ? Math.round(Number(value.replace(',', '.')) * 100)
      : NaN;
    props.onChange(props.denominations.find(({ amountMinor }) => amountMinor === minor)?.id ?? '');
  }

  return (
    <section className={styles.popupRoot} aria-labelledby={`${selectorId}-title`}>
      <header className={styles.popupHeader}>
        <span className={styles.popupStep}>03 | Номинал</span>
        <h2 id={`${selectorId}-title`}>Выберите сумму</h2>
      </header>
      <fieldset className={styles.popupChooser} disabled={props.disabled}>
        <legend className="sr-only">Номинал сертификата</legend>
        <div className={styles.popupOptions}>
          {props.denominations.map((denomination) => (
            <label key={denomination.id} className={styles.popupOption}>
              <input
                type="radio"
                name={selectorId}
                checked={!custom && denomination.id === props.value}
                onChange={() => {
                  setCustom(false);
                  props.onChange(denomination.id);
                }}
              />
              <span>{formatRubles(denomination.amountMinor)}</span>
            </label>
          ))}
          <label className={`${styles.popupOption} ${styles.popupCustomOption}`}>
            <input
              type="radio"
              name={selectorId}
              checked={custom}
              onChange={() => {
                setCustom(true);
                applyEnteredAmount(enteredAmount);
              }}
            />
            <span>Свой</span>
          </label>
        </div>
        {custom ? (
          <div className={styles.popupCustom}>
            <label htmlFor={`${selectorId}-amount`}>Свой номинал, ₽</label>
            <input
              id={`${selectorId}-amount`}
              inputMode="decimal"
              placeholder="Введите сумму"
              value={enteredAmount}
              aria-invalid={invalid}
              aria-describedby={`${selectorId}-amount-help`}
              onChange={(event) => applyEnteredAmount(event.currentTarget.value)}
            />
            <p id={`${selectorId}-amount-help`} aria-live="polite">
              {props.onCustom
                ? `Введите от ${storefrontCustomAmountMinimumMinor / 100} до 1 000 000 ₽, до двух знаков после запятой.`
                : invalid
                  ? 'Такой суммы нет в каталоге.'
                  : 'Можно ввести сумму из опубликованного каталога.'}
            </p>
          </div>
        ) : null}
      </fieldset>
    </section>
  );
}

function formatRubles(amountMinor: number): string {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: amountMinor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function accessibleRubles(amountMinor: number): string {
  return formatRubles(amountMinor).replaceAll('\u00a0', ' ');
}

function CheckIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <path
        d="m3.25 8.1 2.7 2.7 6-6"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function GiftCardNominalStep(props: GiftCardNominalStepProps): React.JSX.Element {
  return (
    <section className={styles.root} aria-label="Шаг 03. Номинал">
      <div className={`gift-sale-step-pill ${styles.stepPill}`}>
        <span>03</span>
        <span aria-hidden="true">|</span>
        <span>Номинал</span>
      </div>

      <div className={styles.amountGrid}>
        {props.denominations.map((denomination) => {
          const selected = denomination.id === props.value;
          return (
            <button
              type="button"
              className={styles.amountButton}
              data-selected={selected}
              aria-pressed={selected}
              aria-label={accessibleRubles(denomination.amountMinor)}
              key={denomination.id}
              onClick={() => props.onChange(denomination.id)}
            >
              <span>{formatRubles(denomination.amountMinor)}</span>
              {selected ? (
                <span className={styles.checkBadge}>
                  <CheckIcon />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}
