#!/bin/sh
# pg_dump -Fc do banco direto para o restic (sem arquivo temporário), aplica a retenção
# e sincroniza a cópia externa. Lock órfão no forget --prune não interrompe o sync externo.
set -eu

STATUS_FILE="${RESTIC_REPOSITORY}/last-backup-status.json"
LOCAL_AT="$(date -Iseconds)"
PRUNE_OK="true"
OFFSITE_AT="null"
OFFSITE_OK="null"
OFFSITE_REMOTE_JSON="null"

write_status() {
  mkdir -p "$(dirname "$STATUS_FILE")" 2>/dev/null || true
  tmp="${STATUS_FILE}.tmp.$$"
  cat >"$tmp" <<EOF
{
  "localAt": "${LOCAL_AT}",
  "localOk": true,
  "pruneOk": ${PRUNE_OK},
  "offsiteAt": ${OFFSITE_AT},
  "offsiteOk": ${OFFSITE_OK},
  "offsiteRemote": ${OFFSITE_REMOTE_JSON}
}
EOF
  mv -f "$tmp" "$STATUS_FILE" 2>/dev/null || rm -f "$tmp"
}

run_prune() {
  restic forget --prune \
    --group-by tags \
    --tag finapp-db \
    --keep-daily "${KEEP_DAILY:-7}" \
    --keep-weekly "${KEEP_WEEKLY:-4}" \
    --keep-monthly "${KEEP_MONTHLY:-12}"
}

echo "[$LOCAL_AT] backup: início"
restic backup \
  --host finapp-backup \
  --tag finapp-db \
  --stdin-filename finapp.dump \
  --stdin-from-command -- pg_dump -Fc --no-owner

# Retenção resiliente: se houver lock órfão, tenta destravar uma vez antes de repetir.
# Falha aqui avisa no stderr mas NÃO aborta a cópia externa.
if ! run_prune; then
  echo "[$(date -Iseconds)] retenção falhou; tentando restic unlock + nova tentativa" >&2
  if restic unlock && run_prune; then
    PRUNE_OK="true"
  else
    PRUNE_OK="false"
    echo "[$(date -Iseconds)] retenção/prune: FALHOU (prosseguindo com cópia externa)" >&2
  fi
fi

echo "[$(date -Iseconds)] backup: ok (pruneOk=${PRUNE_OK})"

# Cópia externa (OFFSITE_REMOTE, ex.: gdrive:finapp-backup): o repositório restic já é
# criptografado, então o destino só guarda arquivos ilegíveis sem a RESTIC_PASSWORD.
# Falha aqui não desfaz o backup local; só vai para o log.
if [ -n "${OFFSITE_REMOTE:-}" ]; then
  OFFSITE_REMOTE_JSON="\"${OFFSITE_REMOTE}\""
  OFFSITE_AT="\"$(date -Iseconds)\""
  if rclone sync "$RESTIC_REPOSITORY" "$OFFSITE_REMOTE" --config "${RCLONE_CONFIG:-/config/rclone/rclone.conf}"; then
    OFFSITE_OK="true"
    echo "[$(date -Iseconds)] cópia externa: ok ($OFFSITE_REMOTE)"
  else
    OFFSITE_OK="false"
    echo "[$(date -Iseconds)] cópia externa: FALHOU ($OFFSITE_REMOTE)" >&2
  fi
fi

write_status
