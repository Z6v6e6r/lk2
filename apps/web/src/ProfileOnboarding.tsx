import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  type LevelAssessmentDefinition,
  type OnboardingUpdate,
  type ProfileOnboarding as Status,
} from '@phub/api-sdk';
import type { AuthGateway } from './auth-gateway.js';
import { PlayerLinkForm } from './ProfilePage.js';
import logo from './assets/padlhub-logo.svg';
import './ProfileOnboarding.css';

type Field = Status['missing'][number];
type Props = {
  api: NonNullable<AuthGateway['onboarding']>;
  gateway?: Pick<AuthGateway, 'startIdentitySubjectLink' | 'verifyIdentitySubjectLink'>;
  userId: string;
  canLink?: boolean;
  onComplete: (result: Status) => void;
  onLogout: () => void;
  onPhoneLogin: () => void;
  signingOut: boolean;
};
const steps: { title: string; fields: Field[] }[] = [
  { title: 'Подтвердите телефон', fields: ['phone'] },
  { title: 'Давайте познакомимся', fields: ['firstName', 'lastName', 'gender', 'birthDate'] },
  { title: 'Ваш город и контакты', fields: ['city', 'email'] },
  { title: 'Ваш уровень в паделе', fields: ['level'] },
];
const cities = ['Москва', 'Питер', 'Сочи', 'Завидово'] as const;
function savedCity(id: string) {
  try {
    return cities.find((c) => c === window.localStorage.getItem('lk2:profile:city:' + id)) ?? '';
  } catch {
    return '';
  }
}
export function ProfileOnboarding({
  api,
  gateway,
  userId,
  canLink,
  onComplete,
  onLogout,
  onPhoneLogin,
  signingOut,
}: Props) {
  const [state, setState] = useState<Status>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [total, setTotal] = useState(0);
  const [method, setMethod] = useState<'known' | 'start' | 'quiz'>();
  const [definition, setDefinition] = useState<LevelAssessmentDefinition>();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const title = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const pending = steps.filter((step) => step.fields.some((f) => state?.missing.includes(f)));
  const current = pending[0];
  const confirmPlayer = canLink && gateway && current?.fields.includes('phone');
  const [checkingPhone, setCheckingPhone] = useState(false);
  const accept = useCallback(
    (next: Status) => {
      if (!active.current) return;
      if (
        next.userId !== userId ||
        !Array.isArray(next.missing) ||
        next.missing.some((f) => !steps.some((step) => step.fields.includes(f)))
      )
        throw new Error('ONBOARDING_INVALID');
      if (!next.missing.length) {
        onComplete(next);
        return;
      }
      setTotal((prev) =>
        Math.max(prev, steps.filter((s) => s.fields.some((f) => next.missing.includes(f))).length),
      );
      setState(next);
    },
    [userId, onComplete],
  );
  useEffect(() => {
    active.current = true;
    let live = true;
    void api
      .getProfileOnboarding()
      .then((next) => {
        if (live) accept(next);
      })
      .catch(() => {
        if (live)
          setError('Не удалось проверить профиль. Проверьте соединение и попробуйте ещё раз.');
      });
    return () => {
      live = false;
      active.current = false;
    };
  }, [api, accept, reload]);
  useEffect(() => {
    title.current?.focus();
  }, [current]);
  function retry() {
    setError('');
    setState(undefined);
    setReload((n) => n + 1);
  }
  // The user may have confirmed in another tab while this session stayed open.
  // Keep an unfinished SMS challenge intact unless the server confirms the link.
  useEffect(() => {
    if (!confirmPlayer || checkingPhone) return;
    let live = true;
    let reading = false;
    async function refresh() {
      if (document.visibilityState !== 'visible' || reading) return;
      reading = true;
      try {
        const next = await api.getProfileOnboarding();
        if (live && !next.missing.includes('phone')) accept(next);
      } catch {
        // A background read cannot replace the last confirmed server state.
      } finally {
        reading = false;
      }
    }
    const onVisible = () => void refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accept, api, confirmPlayer, checkingPhone]);
  async function quiz() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const data = await api.getOwnLevelAssessment();
      setDefinition(data);
      setMethod('quiz');
    } catch {
      setError('Не удалось загрузить анкету. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }
  const branch = definition?.branches[answers[definition.baseQuestionId]?.[0] ?? ''] ?? [];
  const questions = definition
    ? [definition.baseQuestionId, ...branch]
        .map((id) => definition.questions.find((q) => q.id === id))
        .filter((q) => q !== undefined)
    : [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy || signingOut) return;
    const data = new FormData(event.currentTarget);
    const command: OnboardingUpdate = { userId };
    for (const field of current?.fields ?? []) {
      if (!state.missing.includes(field) || field === 'phone') continue;
      if (field === 'level') {
        if (method === 'quiz' && definition) {
          if (!branch.length || questions.some((q) => !answers[q.id]?.length)) {
            setError('Ответьте на все вопросы анкеты.');
            return;
          }
          command.assessment = { version: definition.version, answers };
        } else if (method === 'known') command.level = Number(data.get('level'));
        else if (method === 'start') command.level = 1;
        else return;
      } else if (field === 'city') {
        const city = cities.find((c) => c === data.get('city'));
        if (!city) return;
        command.city = city;
      } else if (field === 'gender') {
        const gender = data.get('gender');
        if (gender !== 'M' && gender !== 'F') return;
        command.gender = gender;
      } else {
        const value = data.get(field);
        if (typeof value !== 'string') return;
        command[field] = value.trim();
      }
    }
    setBusy(true);
    setError('');
    try {
      accept(await api.saveProfileOnboarding(command));
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status === 409) {
        retry();
        return;
      }
      setError(
        e instanceof Error && 'status' in e && e.status === 400
          ? current?.fields.includes('firstName')
            ? 'Проверьте дату рождения и написание имени и фамилии.'
            : current?.fields.includes('email')
              ? 'Проверьте город и адрес электронной почты.'
              : 'Проверьте указанный уровень и ответы анкеты.'
          : 'Не удалось сохранить данные. Повторите попытку или проверьте профиль.',
      );
    } finally {
      setBusy(false);
    }
  }
  const needs = (field: Field) => state?.missing.includes(field);
  return (
    <main className="onboarding-shell">
      <section aria-labelledby="onboarding-title" className="onboarding-card">
        <img src={logo} alt="ПаделхАБ" width="116" />
        {current && total > 1 ? (
          <div className="onboarding-progress">
            Шаг {total - pending.length + 1} из {total}
            <progress
              value={total - pending.length + 1}
              max={total}
              aria-label="Заполнение профиля"
            />
          </div>
        ) : null}
        <h1 id="onboarding-title" tabIndex={-1} ref={title}>
          {confirmPlayer ? 'Подключите профиль игрока' : (current?.title ?? 'Проверяем профиль')}
        </h1>
        {!state && !error ? <p role="status">Загружаем данные…</p> : null}
        {needs('phone') ? (
          <>
            {confirmPlayer && gateway ? (
              <PlayerLinkForm
                onboarding
                disabled={signingOut}
                onBusy={setCheckingPhone}
                link={{
                  start: (phone) => gateway.startIdentitySubjectLink(phone, 'PLAYER_ID'),
                  verify: async (input) => {
                    const result = await gateway.verifyIdentitySubjectLink(input);
                    retry();
                    return result;
                  },
                }}
              />
            ) : (
              <p>Войдите по СМС с номером вашего игрового профиля.</p>
            )}
            <button
              type="button"
              className={confirmPlayer ? 'onboarding-switch' : 'onboarding-next'}
              onClick={onPhoneLogin}
              disabled={signingOut || checkingPhone}
            >
              {confirmPlayer ? 'Выйти и войти по СМС' : 'Перейти ко входу по СМС'}
            </button>
          </>
        ) : current ? (
          <form key={current.title} onChange={() => setError('')} onSubmit={(e) => void submit(e)}>
            <fieldset disabled={busy || signingOut}>
              {current.fields.includes('firstName') ? (
                <>
                  {needs('firstName') || needs('lastName') ? (
                    <p>Другие игроки увидят ваше имя и фамилию в чате и списках участников.</p>
                  ) : null}
                  {needs('firstName') ? (
                    <label>
                      Имя
                      <input name="firstName" required autoComplete="given-name" maxLength={80} />
                    </label>
                  ) : null}
                  {needs('lastName') ? (
                    <label>
                      Фамилия
                      <input name="lastName" required autoComplete="family-name" maxLength={80} />
                    </label>
                  ) : null}
                  {needs('gender') ? (
                    <label>
                      Пол
                      <select name="gender" defaultValue="" required>
                        <option disabled value="">
                          Выберите пол
                        </option>
                        <option value="M">Мужской</option>
                        <option value="F">Женский</option>
                      </select>
                    </label>
                  ) : null}
                  {needs('birthDate') ? (
                    <label>
                      Дата рождения
                      <input
                        type="date"
                        autoComplete="bday"
                        min="1900-01-01"
                        max={new Date().toISOString().slice(0, 10)}
                        name="birthDate"
                        required
                      />
                      <small>Дата рождения видна только вам.</small>
                    </label>
                  ) : null}
                </>
              ) : null}
              {current.fields.includes('city') ? (
                <>
                  {needs('city') ? (
                    <label>
                      Город
                      <select name="city" required defaultValue={savedCity(userId)}>
                        <option value="" disabled>
                          Выберите город
                        </option>
                        {cities.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {needs('email') ? (
                    <label>
                      Электронная почта
                      <input
                        type="email"
                        autoComplete="email"
                        name="email"
                        required
                        maxLength={254}
                      />
                      <small>Почту не увидят другие игроки.</small>
                    </label>
                  ) : null}
                </>
              ) : null}
              {current.fields.includes('level') ? (
                <>
                  <p>
                    Укажите предварительный уровень. Для записи на игры с ограничениями нужен
                    уровень, подтверждённый клубом.
                  </p>
                  {(['start', 'known', 'quiz'] as const).map((value, index) => (
                    <button
                      type="button"
                      className="onboarding-choice"
                      key={value}
                      aria-pressed={method === value}
                      onClick={() => {
                        setError('');
                        if (value === 'quiz') void quiz();
                        else setMethod(value);
                      }}
                    >
                      {['Я только начинаю', 'Знаю свой уровень', 'Пройти анкету'][index]}
                    </button>
                  ))}
                  {method === 'known' ? (
                    <label>
                      Уровень от 1 до 7
                      <input
                        required
                        name="level"
                        type="number"
                        inputMode="decimal"
                        min="1"
                        max="7"
                        step="0.01"
                      />
                    </label>
                  ) : null}
                  {method === 'quiz'
                    ? questions.map((q) => (
                        <fieldset key={q.id}>
                          <legend>{q.text}</legend>
                          {q.options.map((option) => (
                            <label className="onboarding-answer" key={option.id}>
                              <input
                                type={q.type === 'multi' ? 'checkbox' : 'radio'}
                                name={q.id}
                                checked={answers[q.id]?.includes(option.id) ?? false}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  const before = answers[q.id] ?? [];
                                  setAnswers({
                                    ...(q.id === definition?.baseQuestionId ? {} : answers),
                                    [q.id]:
                                      q.type === 'single'
                                        ? [option.id]
                                        : checked
                                          ? [...before, option.id]
                                          : before.filter((v) => v !== option.id),
                                  });
                                }}
                              />
                              {option.label}
                            </label>
                          ))}
                        </fieldset>
                      ))
                    : null}
                </>
              ) : null}
              <button
                className="onboarding-next"
                disabled={needs('level') && current.fields.includes('level') && !method}
                type="submit"
              >
                {busy ? 'Подождите…' : pending.length > 1 ? 'Продолжить' : 'Сохранить и продолжить'}
              </button>
            </fieldset>
          </form>
        ) : null}
        {error ? (
          <div role="alert">
            {error}{' '}
            <button type="button" onClick={retry}>
              Проверить профиль
            </button>
          </div>
        ) : null}
        <footer>
          <a href="/support" target="_blank" rel="noreferrer">
            Поддержка
          </a>
          <button type="button" disabled={busy || signingOut || checkingPhone} onClick={onLogout}>
            Выйти
          </button>
        </footer>
      </section>
    </main>
  );
}
