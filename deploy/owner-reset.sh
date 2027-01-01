#!/usr/bin/env bash
# Последний запасной путь владельца: потеряны и телефон, и все запасные коды. Стирает ключи студии, код владельца остаётся.
#   sudo bash /opt/forma/repo/deploy/owner-reset.sh        стереть ключи и закрепить студию заново
#   sudo bash /opt/forma/repo/deploy/owner-reset.sh log    журнал безопасности: входы, неудачные попытки, смена цен
ROOT=/opt/forma; DC="docker compose --project-directory $ROOT -f $ROOT/repo/deploy/docker-compose.yml"
[ "${1:-}" = log ] && exec $DC exec -T api node src/cli.js log
read -r -p "Стереть ключи студии? Все открытые устройства закроются. Напишите да: " a; [ "$a" = да ] || exit 1
exec $DC exec -T api node src/cli.js owner-reset
