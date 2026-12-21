#!/usr/bin/env bash
# Installerar HueDeck som tjänst på en Raspberry Pi (eller annan Linux med systemd),
# plus en timer som hämtar nya versioner från GitHub och startar om automatiskt.
#
# Kör en gång, från repot:
#   sudo ./deploy/install.sh
#
# Inställningar via miljövariabler:
#   SERVICE   namnet på tjänsten (standard: huedeck)
#   INTERVAL  hur ofta GitHub kollas (standard: 1min, till exempel 5min eller 1h)
#   BRANCH    grenen som följs (standard: main)

main() {
  set -euo pipefail

  if [ "$(id -u)" -ne 0 ]; then
    echo "Kör med sudo: sudo ./deploy/install.sh" >&2
    exit 1
  fi

  local repo owner service interval branch node unit_dir
  repo="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
  owner="$(stat -c %U "$repo")"
  service="${SERVICE:-huedeck}"
  interval="${INTERVAL:-1min}"
  branch="${BRANCH:-main}"
  unit_dir=/etc/systemd/system

  if ! sudo -u "$owner" -H git -C "$repo" rev-parse --git-dir >/dev/null 2>&1; then
    echo "$repo är inte ett git-repo. Klona det med: git clone https://github.com/MrYakobo/huedeck" >&2
    exit 1
  fi
  if ! node="$(command -v node)"; then
    echo "Hittar inte node. Installera Node 18 eller nyare först." >&2
    exit 1
  fi

  chmod +x "$repo/deploy/update.sh"

  # 1. Själva HueDeck-tjänsten. Finns den redan rör vi den inte.
  if systemctl cat "$service.service" >/dev/null 2>&1; then
    echo "Tjänsten $service finns redan, låter den vara som den är."
  else
    cat > "$unit_dir/$service.service" <<EOF
[Unit]
Description=HueDeck
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$repo
ExecStart=$node hue.js
Restart=always
User=$owner

[Install]
WantedBy=multi-user.target
EOF
    echo "Skapade $unit_dir/$service.service"
  fi

  # 2. Uppdateringen, som körs av timern
  cat > "$unit_dir/$service-update.service" <<EOF
[Unit]
Description=Hämta nya versioner av $service från GitHub
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment="REPO=$repo"
Environment="SERVICE=$service"
Environment="BRANCH=$branch"
ExecStart=$repo/deploy/update.sh
EOF

  # 3. Timern
  cat > "$unit_dir/$service-update.timer" <<EOF
[Unit]
Description=Kolla efter nya versioner av $service

[Timer]
OnBootSec=2min
OnUnitActiveSec=$interval
RandomizedDelaySec=10s

[Install]
WantedBy=timers.target
EOF
  echo "Skapade $service-update.service och $service-update.timer (var $interval)"

  systemctl daemon-reload
  systemctl enable --now "$service.service"
  systemctl enable --now "$service-update.timer"

  echo
  echo "Klart. HueDeck uppdateras nu automatiskt när något pushas till $branch."
  echo "  Se vad som hänt:   journalctl -u $service-update -n 20"
  echo "  Uppdatera direkt:  sudo systemctl start $service-update"
  echo "  Stäng av:          sudo systemctl disable --now $service-update.timer"
  exit 0
}

main "$@"
