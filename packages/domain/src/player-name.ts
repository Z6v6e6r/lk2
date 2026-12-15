export const DEFAULT_PLAYER_NAME = 'Игрок ПадлхАБ';

// A Keycloak username can include the phone followed by a realm suffix.
export function publicPlayerName(value: string): string {
  const name = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return !name || name.includes('@') || name.includes('_') || /(?:\d[\s()+.-]*){7}/u.test(name)
    ? DEFAULT_PLAYER_NAME
    : name;
}

export function personalNamePart(value: string): boolean {
  return (
    value.length <= 80 &&
    /^[\p{L}][\p{L}\p{M}]*(?:[ '’‐‑-][\p{L}][\p{L}\p{M}]*)*$/u.test(value) &&
    !/^(?:игрок|падлхаб|паделхаб|пользователь|участник|организатор|гость|user|null|undefined|player)$/iu.test(
      value,
    )
  );
}
