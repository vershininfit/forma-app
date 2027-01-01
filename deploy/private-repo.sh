#!/usr/bin/env bash
# Закрытый репозиторий: сервер забирает обновления по своему ключу, который умеет только читать этот один репозиторий.
# Порядок важен: сначала этот скрипт, и только потом «Make private» на GitHub. Иначе автообновление остановится.
#   sudo bash /opt/forma/repo/deploy/private-repo.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
R="${REPO:-/opt/forma/repo}"; K="${KEY:-/root/.ssh/forma_repo}"; URL="${URL:-git@github.com:vershininfit/forma-app.git}"
mkdir -p "$(dirname "$K")"; chmod 700 "$(dirname "$K")"; [ -f "$K" ] || ssh-keygen -q -t ed25519 -N '' -C 'forma-server' -f "$K"
export GIT_SSH_COMMAND="ssh -i $K -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"
echo; echo "1) Откройте https://github.com/vershininfit/forma-app/settings/keys/new"
echo "2) Title: forma-server. «Allow write access» НЕ включайте. В поле Key вставьте строку:"; echo; cat "$K.pub"; echo
read -r -p "Добавили? Нажмите Enter: " _
git ls-remote "$URL" main >/dev/null || { echo "GitHub ключ не принял. Ничего не менял, проверьте шаг 2 и запустите ещё раз."; exit 1; }
git -C "$R" config core.sshCommand "$GIT_SSH_COMMAND"; git -C "$R" remote set-url origin "$URL"; git -C "$R" fetch -q origin main
echo "Готово: обновления идут по ключу. Теперь можно закрыть репозиторий: Settings, Danger Zone, Change visibility, Private."
