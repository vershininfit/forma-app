#!/usr/bin/env bash
# Ключи входа через Яндекс ID и VK ID: спрашивает, записывает в /opt/forma/.env и перезапускает сервер.
#   sudo bash /opt/forma/repo/deploy/login-keys.sh
# Пустой ответ оставляет прежнее значение. Секрет на экране не показывается и в чат его присылать не нужно.
set -euo pipefail
ROOT="${FORMA_ROOT:-/opt/forma}"; ENV="$ROOT/.env"
[ -f "$ENV" ] || { echo "Не найден $ENV: сначала установка (setup.sh)"; exit 1; }
if grep -q 'будут указаны' "$ROOT/repo/privacy.html"; then
  echo "Стоп: в политике конфиденциальности ещё нет ИНН и почты (privacy.html). Без них вход включать нельзя."; exit 1
fi
put() {   # имя значение: заменить строку или добавить
  local t; t=$(mktemp "$ENV.XXXX"); grep -v "^$1=" "$ENV" > "$t" || true; printf '%s=%s\n' "$1" "$2" >> "$t"
  chmod 600 "$t"; chown --reference="$ENV" "$t"; mv "$t" "$ENV"
}
ask() {   # имя подсказка шаблон [-s]
  local v; read -r ${4:-} -p "$2: " v; [ -n "${4:-}" ] && echo
  v=$(printf '%s' "$v" | tr -d '[:space:]'); [ -z "$v" ] && { echo "  без изменений"; return; }
  [[ "$v" =~ $3 ]] || { echo "  не похоже на ключ, пропускаю"; return; }
  put "$1" "$v"; echo "  записано"
}
cp -p "$ENV" "$ENV.bak"
echo "Адрес возврата в обоих кабинетах: https://appforma.pro/v1/auth/cb"
ask YANDEX_CLIENT_ID     "Яндекс, ClientID" '^[A-Za-z0-9]{16,64}$'
ask YANDEX_CLIENT_SECRET "Яндекс, Client secret (ввод не виден)" '^[A-Za-z0-9]{16,64}$' -s
ask VK_CLIENT_ID         "VK ID, ID приложения (цифры)" '^[0-9]{5,12}$'
[ "${NO_RESTART:-}" = 1 ] && exit 0
bash "$ROOT/repo/deploy/update.sh"
for i in 1 2 3 4 5 6 7 8 9 10; do sleep 3; curl -fsS https://appforma.pro/v1/auth/methods && { echo; echo "Готово: true означает, что способ включён."; exit 0; }; done
echo "Сервер не ответил. Прежние настройки лежат в $ENV.bak"; exit 1
