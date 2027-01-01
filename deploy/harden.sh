#!/usr/bin/env bash
# Защита самого сервера. Запускать один раз после установки, повторный запуск безопасен:
#   sudo bash /opt/forma/repo/deploy/harden.sh
# 1) снаружи открыты только сайт и вход администратора; 2) вход на сервер только по ключу, без пароля;
# 3) перебор входа блокируется; 4) обновления безопасности ставятся сами; 5) секреты и копии читает только администратор.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
export DEBIAN_FRONTEND=noninteractive
say "1/5 Программы"; apt-get update -qq; apt-get install -y -qq ufw fail2ban unattended-upgrades >/dev/null

say "2/5 Вход только по ключу"
AK=/root/.ssh/authorized_keys; SSHD=/etc/ssh/sshd_config.d/00-forma.conf
PORTS="$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | sort -u)"; PORTS="${PORTS:-22}"
if [ -s "$AK" ] && grep -qE '^(ssh-|ecdsa-|sk-)' "$AK"; then
  cp -a "$SSHD" "$SSHD.old" 2>/dev/null || rm -f "$SSHD.old"
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\nPubkeyAuthentication yes\nMaxAuthTries 4\nLoginGraceTime 30\nX11Forwarding no\n' > "$SSHD"
  if sshd -t; then systemctl reload ssh 2>/dev/null || systemctl reload sshd; echo "Пароль отключён, вход по ключу"
  else rm -f "$SSHD"; [ -f "$SSHD.old" ] && mv "$SSHD.old" "$SSHD"; echo "Настройка не подошла, вернул как было"; fi
else echo "ПРОПУСК: на сервере нет вашего ключа. Отключить пароль сейчас значило бы потерять доступ."; fi

say "3/5 Открыты только сайт и вход администратора"
for p in $PORTS; do ufw allow "$p/tcp" >/dev/null; done; ufw allow 80/tcp >/dev/null; ufw allow 443 >/dev/null
ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null; ufw --force enable >/dev/null; ufw status | sed -n 1,12p

say "4/5 Перебор и обновления"
printf '[sshd]\nenabled=true\nbackend=systemd\nmaxretry=5\nfindtime=10m\nbantime=1h\nbantime.increment=true\n' > /etc/fail2ban/jail.d/forma.conf
systemctl enable fail2ban >/dev/null 2>&1; systemctl restart fail2ban
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades

say "5/5 Секреты и копии"
ROOT=/opt/forma; chmod 600 "$ROOT"/.env* 2>/dev/null || true; mkdir -p "$ROOT/backups"; chmod 700 "$ROOT/backups"; chmod 600 "$ROOT"/backups/* 2>/dev/null || true
cat <<'T'

Готово. НЕ закрывайте это окно: откройте второе окно «Терминала» и зайдите на сервер ещё раз.
Зашли — всё в порядке. Не зашли — в этом окне выполните:
  rm /etc/ssh/sshd_config.d/00-forma.conf; ufw disable; systemctl reload ssh
T
