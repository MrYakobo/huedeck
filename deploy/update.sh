#!/usr/bin/env bash
# Hämtar senaste versionen från GitHub och startar om HueDeck om något har ändrats.
# Körs av huedeck-update.timer (se install.sh), men går också att köra för hand:
#   sudo ./deploy/update.sh
#
# Inställningar via miljövariabler:
#   REPO     mappen med repot (standard: mappen ovanför det här skriptet)
#   SERVICE  systemd-tjänsten som ska startas om (standard: huedeck)
#   BRANCH   grenen som följs (standard: main)

# Allt ligger i en funktion så att bash läser hela skriptet innan det körs.
# Annars kan en git pull som ändrar den här filen ge konstiga fel mitt i körningen.
main() {
  set -euo pipefail

  local repo service branch owner before after
  repo="${REPO:-$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)}"
  service="${SERVICE:-huedeck}"
  branch="${BRANCH:-main}"
  owner="$(stat -c %U "$repo")"

  # Git körs som den som äger repot, så att filrättigheter och git-inloggning stämmer
  git_as_owner() {
    if [ "$(id -un)" = "$owner" ]; then
      git -C "$repo" "$@"
    else
      sudo -u "$owner" -H git -C "$repo" "$@"
    fi
  }

  git_as_owner fetch --quiet origin "$branch"
  before="$(git_as_owner rev-parse HEAD)"
  after="$(git_as_owner rev-parse "origin/$branch")"

  if [ "$before" = "$after" ]; then
    exit 0
  fi

  # Bara snabbspolning: finns det lokala ändringar som krockar avbryts det, och inget startas om
  if ! git_as_owner merge --ff-only --quiet "origin/$branch"; then
    echo "Kunde inte uppdatera: lokala ändringar i $repo krockar med $branch. Ingenting startades om." >&2
    exit 1
  fi

  echo "Uppdaterade ${before:0:7} → ${after:0:7}:"
  git_as_owner log --oneline "$before..$after" | sed 's/^/  /'

  systemctl restart "$service"
  echo "Startade om $service"
  exit 0
}

main "$@"
