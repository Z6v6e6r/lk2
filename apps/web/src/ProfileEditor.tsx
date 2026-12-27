import type { ProfileEditor, ProfileEditorFields, ProfileEditorUpdate } from '@phub/api-sdk';
import { useEffect, useRef, useState } from 'react';
import type { AuthGateway } from './auth-gateway.js';
import './ProfileEditor.css';

type Api = NonNullable<AuthGateway['profileEditor']>;
const errors: Record<string, string> = {
  PROFILE_EDITOR_INVALID: 'Проверьте имя, фамилию, дату рождения и ник Telegram.',
  PROFILE_EDITOR_CONFLICT: 'Профиль изменился. Закройте редактор и откройте его заново.',
  PROFILE_EMAIL_CODE_INVALID: 'Код неверный или устарел. Проверьте код или запросите новый.',
  PROFILE_EMAIL_LIMIT: 'Повторите через минуту. Можно запросить до пяти писем за час.',
  PROFILE_EMAIL_DISABLED: 'Отправка писем временно недоступна.',
  PROFILE_AVATAR_DISABLED: 'Загрузка фото временно недоступна.',
  PROFILE_PHOTO_TOO_LARGE: 'Фото слишком большое. Выберите файл поменьше.',
  PROFILE_PHOTO_INVALID: 'Не удалось открыть фото. Выберите другое изображение.',
};
function errorText(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  return errors[code] ?? 'Не удалось выполнить действие. Проверьте соединение и повторите попытку.';
}
function Choice<T extends string>({
  title,
  value,
  options,
  change,
  optional = false,
}: {
  title: string;
  value: T | null;
  options: readonly (readonly [T, string])[];
  change: (v: T | null) => void;
  optional?: boolean;
}) {
  return (
    <fieldset className="pe-choice">
      <legend>{title}</legend>
      <div>
        {options.map(([id, text]) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === value}
            onClick={() => change(optional && id === value ? null : id)}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
type Props = {
  api: Api;
  userId: string;
  photo: string | null;
  preferencesOnly: boolean;
  onSaved: (result: ProfileEditor) => void;
};
export function ProfileEditorPanel(props: Props) {
  const { api, userId } = props;
  const [result, setResult] = useState<ProfileEditor | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void api
      .getProfileEditor()
      .then((data) => {
        if (data.userId !== userId) throw new Error('PROFILE_SUBJECT_CHANGED');
        if (current) setResult(data);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [api, userId, attempt]);
  if (failed)
    return (
      <div className="pe-message" role="alert">
        Не удалось загрузить профиль.{' '}
        <button
          type="button"
          onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}
        >
          Повторить
        </button>
      </div>
    );
  if (result?.userId !== userId)
    return (
      <p className="pe-message" role="status">
        Загружаем данные…
      </p>
    );
  return <EditorForm {...props} initial={result} />;
}
function draft(data: ProfileEditor) {
  return {
    firstName: data.firstName ?? '',
    lastName: data.lastName ?? '',
    birthDate: data.birthDate ?? '',
    gender: data.gender,
    telegram: data.telegram ? '@' + data.telegram : '',
    hand: data.hand,
    side: data.side,
    style: data.style,
  };
}
function EditorForm({
  initial,
  api,
  userId,
  photo,
  preferencesOnly,
  onSaved,
}: Props & { initial: ProfileEditor }) {
  const [saved, setSaved] = useState(initial);
  const [fields, setFields] = useState(() => draft(initial));
  const [email, setEmail] = useState(initial.pendingEmail ?? initial.email ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'save' | 'request' | 'confirm' | 'photo' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [avatar, setAvatar] = useState(initial.avatarUrl ?? photo);
  const file = useRef<HTMLInputElement>(null);
  const retry = useRef<{ input: string; key: string } | null>(null);
  const focusTarget = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  useEffect(() => {
    if (!busy && (notice || error)) focusTarget.current?.focus({ preventScroll: true });
  }, [notice, error, busy]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const changed = JSON.stringify(fields) !== JSON.stringify(draft(saved));
  const pending = saved.pendingEmail === email.trim() && saved.challengeId;
  const verified = saved.verified && email.trim() === saved.email;
  async function send(input: ProfileEditorUpdate) {
    if (busy) return;
    setBusy(input.action);
    setNotice('');
    setError('');
    try {
      const serialized = JSON.stringify(input);
      if (retry.current?.input !== serialized)
        retry.current = { input: serialized, key: crypto.randomUUID() };
      const next = await api.updateProfileEditor(input, retry.current.key);
      if (!active.current) return;
      if (next.userId !== userId) throw new Error('PROFILE_SUBJECT_CHANGED');
      retry.current = null;
      setSaved(next);
      if (input.action === 'save') {
        setFields(draft(next));
        onSaved({ ...next, avatarUrl: avatar ?? next.avatarUrl });
        setNotice(
          email.trim() !== next.email && !next.pendingEmail
            ? 'Профиль сохранён. Подтвердите новую почту отдельно.'
            : 'Изменения сохранены',
        );
      } else {
        setCode('');
        setEmail(next.pendingEmail ?? next.email ?? '');
        setNotice(
          input.action === 'request'
            ? 'Запрос принят. Введите код из письма в течение 10 минут.'
            : 'Почта подтверждена',
        );
      }
    } catch (e) {
      if (active.current) setError(errorText(e));
    } finally {
      if (active.current) setBusy(null);
    }
  }
  async function upload(image: File) {
    if (busy) return;
    setNotice('');
    setError('');
    if (
      !['image/jpeg', 'image/webp', 'image/avif', 'image/png'].includes(image.type) ||
      image.size > 8 * 1024 * 1024 ||
      !image.size
    ) {
      setError('Выберите JPEG, PNG, WebP или AVIF до 8 МБ.');
      return;
    }
    setBusy('photo');
    try {
      const result = await api.uploadProfileAvatar(userId, image);
      if (!active.current) return;
      const avatarUrl = result.avatarUrl + '?v=' + Date.now();
      setAvatar(avatarUrl);
      onSaved({ ...saved, avatarUrl });
      setNotice('Фото обновлено');
    } catch (e) {
      if (active.current) setError(errorText(e));
    } finally {
      if (active.current) setBusy(null);
    }
  }
  const subject = { userId, version: saved.version };
  return (
    <div className="pe-editor">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!fields.gender) {
            setError('Укажите пол.');
            return;
          }
          const data: ProfileEditorFields = {
            ...fields,
            firstName: fields.firstName.trim(),
            lastName: fields.lastName.trim(),
            telegram: fields.telegram.trim().replace(/^@/u, '') || null,
            gender: fields.gender,
          };
          void send({ ...subject, action: 'save', fields: data });
        }}
      >
        <fieldset disabled={!!busy} className="pe-body">
          {!preferencesOnly && (
            <>
              <div className="pe-photo">
                {avatar ? (
                  <img src={avatar} alt="Фото профиля" />
                ) : (
                  <span aria-hidden="true">
                    {fields.firstName[0]}
                    {fields.lastName[0]}
                  </span>
                )}
                <div>
                  <button type="button" className="pe-link" onClick={() => file.current?.click()}>
                    {busy === 'photo' ? 'Загружаем…' : 'Изменить фото'}
                  </button>
                  <small>До 8 МБ · Сохранится сразу</small>
                </div>
                <input
                  hidden
                  ref={file}
                  type="file"
                  aria-label="Выбрать фото"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  onChange={(event) => {
                    const image = event.target.files?.[0];
                    event.target.value = '';
                    if (image) void upload(image);
                  }}
                />
              </div>
              <section>
                <h3>Личные данные</h3>
                <div className="pe-card">
                  <div className="pe-names">
                    <label>
                      Имя
                      <input
                        required
                        maxLength={80}
                        autoComplete="given-name"
                        value={fields.firstName}
                        onChange={(e) => setFields({ ...fields, firstName: e.target.value })}
                      />
                    </label>
                    <label>
                      Фамилия
                      <input
                        required
                        maxLength={80}
                        autoComplete="family-name"
                        value={fields.lastName}
                        onChange={(e) => setFields({ ...fields, lastName: e.target.value })}
                      />
                    </label>
                  </div>
                  <label>
                    Дата рождения
                    <input
                      type="date"
                      autoComplete="bday"
                      min="1900-01-01"
                      max={new Date().toISOString().slice(0, 10)}
                      required
                      value={fields.birthDate}
                      onChange={(e) => setFields({ ...fields, birthDate: e.target.value })}
                    />
                  </label>
                  <Choice
                    title="Пол"
                    value={fields.gender}
                    options={
                      [
                        ['M', 'Мужской'],
                        ['F', 'Женский'],
                      ] as const
                    }
                    change={(gender) => setFields({ ...fields, gender })}
                  />
                </div>
              </section>
              <section>
                <h3>Контакты</h3>
                <div className="pe-card">
                  <label>
                    Ник в Telegram
                    <input
                      autoCapitalize="none"
                      spellCheck={false}
                      value={fields.telegram}
                      maxLength={33}
                      placeholder="@username"
                      pattern="@?[A-Za-z][A-Za-z0-9_]{4,31}"
                      title="От 5 до 32 символов. Латинские буквы, цифры и подчёркивание, первая буква латинская."
                      onChange={(e) => setFields({ ...fields, telegram: e.target.value })}
                    />
                  </label>
                  <div className="pe-mail">
                    <label>
                      Электронная почта
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        maxLength={254}
                        placeholder="name@example.com"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          setCode('');
                        }}
                        form="pe-verify"
                      />
                    </label>
                    {verified ? (
                      <span className="pe-ok">Подтверждена</span>
                    ) : (
                      <button
                        className="pe-link"
                        type="submit"
                        form="pe-verify"
                        disabled={!email.trim() || busy !== null}
                      >
                        {pending ? 'Отправить ещё раз' : 'Получить код'}
                      </button>
                    )}
                    {saved.email && saved.email !== email.trim() && (
                      <small>До подтверждения останется {saved.email}</small>
                    )}
                    {pending && (
                      <>
                        <label>
                          Код из письма
                          <input
                            form="pe-confirm"
                            autoComplete="one-time-code"
                            inputMode="numeric"
                            pattern="[0-9]{8}"
                            placeholder="8 цифр"
                            maxLength={8}
                            required
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                          />
                        </label>
                        <button
                          className="pe-link"
                          form="pe-confirm"
                          type="submit"
                          disabled={code.length !== 8}
                        >
                          Подтвердить почту
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </section>
            </>
          )}
          <section>
            <h3>Игровые предпочтения</h3>
            <div className="pe-card">
              <Choice
                optional
                title="Ведущая рука"
                value={fields.hand}
                options={
                  [
                    ['RIGHT', 'Правая'],
                    ['LEFT', 'Левая'],
                  ] as const
                }
                change={(hand) => setFields({ ...fields, hand })}
              />
              <Choice
                optional
                title="Квадрат"
                value={fields.side}
                options={
                  [
                    ['RIGHT', 'Правый'],
                    ['LEFT', 'Левый'],
                    ['BOTH', 'Оба'],
                  ] as const
                }
                change={(side) => setFields({ ...fields, side })}
              />
              <Choice
                optional
                title="Стиль игры"
                value={fields.style}
                options={
                  [
                    ['ATTACK', 'Атака'],
                    ['DEFENCE', 'Защита'],
                    ['BALANCED', 'Баланс'],
                  ] as const
                }
                change={(style) => setFields({ ...fields, style })}
              />
            </div>
          </section>
        </fieldset>
        <div className="pe-save" ref={focusTarget} tabIndex={-1}>
          {error ? <p role="alert">{error}</p> : notice ? <p role="status">{notice}</p> : null}
          <button type="submit" disabled={!!busy || !changed}>
            {busy === 'save' ? 'Сохраняем…' : 'Сохранить изменения'}
          </button>
        </div>
      </form>
      <form
        id="pe-verify"
        onSubmit={(e) => {
          e.preventDefault();
          void send({ ...subject, action: 'request', email: email.trim() });
        }}
      />
      <form
        id="pe-confirm"
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) void send({ ...subject, action: 'confirm', challengeId: pending, code });
        }}
      />
    </div>
  );
}
