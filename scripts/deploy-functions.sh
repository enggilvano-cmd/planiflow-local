#!/usr/bin/env bash
# =============================================================================
# Instala as Edge Functions do Planiflow no Supabase self-hosted (via SSH).
#
# Uso (Git Bash, na raiz do projeto):
#   bash scripts/deploy-functions.sh usuario@192.168.0.119
#
# Pede a senha SSH duas vezes (cópia + execução) e, se o usuário não estiver no
# grupo docker, a senha do sudo. Nenhuma senha é gravada.
#
# O que faz no servidor:
#   1. Localiza o contêiner das Edge Functions e a pasta montada em /home/deno/functions
#   2. Faz backup da pasta atual  (~/planiflow-functions-backup-<data>.tar.gz)
#   3. Copia as funções do projeto (mantém main/ e hello/ da instalação; remove ensure-admin/)
#   4. Gera CRON_SECRET no .env do docker-compose, se ainda não existir
#   5. Cria docker-compose.override.yml repassando CRON_SECRET/VAPID ao contêiner
#   6. Recria o contêiner das funções e confere as variáveis (só nomes, nunca valores)
# =============================================================================
set -euo pipefail

TARGET="${1:-}"
if [[ -z "$TARGET" || "$TARGET" != *@* ]]; then
  echo "Uso: bash scripts/deploy-functions.sh usuario@host"
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> Empacotando funções (sem testes)..."
tar -czf "$WORK/functions.tar.gz" -C "$ROOT/supabase/functions" \
  --exclude='_tests' --exclude='ensure-admin' --exclude='*.test.ts' .

cat > "$WORK/remote.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail
rm -rf /tmp/planiflow-deploy && mkdir -p /tmp/planiflow-deploy
mv /tmp/planiflow-functions.tar.gz /tmp/planiflow-deploy/functions.tar.gz
rm -f /tmp/planiflow-remote.sh
cd /tmp/planiflow-deploy

DOCKER="docker"
if ! docker ps >/dev/null 2>&1; then DOCKER="sudo docker"; fi

C="$($DOCKER ps --format '{{.Names}}' | grep -E 'edge-functions|functions' | head -1 || true)"
if [[ -z "$C" ]]; then echo "ERRO: contêiner das Edge Functions não encontrado."; exit 1; fi
echo "==> Contêiner: $C"

FN_DIR="$($DOCKER inspect -f '{{range .Mounts}}{{if eq .Destination "/home/deno/functions"}}{{.Source}}{{end}}{{end}}' "$C")"
WD="$($DOCKER inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$C")"
SVC="$($DOCKER inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$C")"
if [[ -z "$FN_DIR" || -z "$WD" || -z "$SVC" ]]; then
  echo "ERRO: não consegui descobrir pasta/compose (FN_DIR=$FN_DIR WD=$WD SVC=$SVC)"; exit 1
fi
echo "==> Pasta das funções: $FN_DIR"
echo "==> Projeto compose:   $WD (serviço: $SVC)"

SUDO=""; [[ -w "$FN_DIR" && -w "$WD" ]] || SUDO="sudo"

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$HOME/planiflow-functions-backup-$STAMP.tar.gz"
$SUDO tar -czf "$BACKUP" -C "$FN_DIR" .
$SUDO chown "$(id -u):$(id -g)" "$BACKUP" 2>/dev/null || true
echo "==> Backup da pasta atual: $BACKUP"

mkdir -p new && tar -xzf functions.tar.gz -C new
for d in new/*/; do
  name="$(basename "$d")"
  $SUDO rm -rf "$FN_DIR/$name"
  $SUDO cp -r "$d" "$FN_DIR/$name"
  echo "    + $name"
done
if [[ -d "$FN_DIR/ensure-admin" ]]; then $SUDO rm -rf "$FN_DIR/ensure-admin"; echo "    - ensure-admin (removida)"; fi

# CRON_SECRET no .env do compose
if ! $SUDO grep -q '^CRON_SECRET=' "$WD/.env" 2>/dev/null; then
  SECRET="$(openssl rand -hex 32)"
  echo "CRON_SECRET=$SECRET" | $SUDO tee -a "$WD/.env" >/dev/null
  echo "==> CRON_SECRET gerado e salvo em $WD/.env"
  NEW_SECRET="$SECRET"
else
  echo "==> CRON_SECRET já existia em $WD/.env (mantido)"
  NEW_SECRET=""
fi

# Repassar variáveis ao contêiner via override (não mexe no docker-compose.yml)
OV="$WD/docker-compose.override.yml"
if [[ -f "$OV" ]]; then
  if $SUDO grep -q 'CRON_SECRET' "$OV"; then
    echo "==> $OV já repassa CRON_SECRET"
  else
    echo "ATENÇÃO: $OV já existe e não repassa CRON_SECRET."
    echo "         Adicione manualmente em services.$SVC.environment:"
    echo "           CRON_SECRET: \${CRON_SECRET}"
  fi
else
  $SUDO tee "$OV" >/dev/null <<YAML
# Criado pelo deploy do Planiflow: variáveis extras das Edge Functions
services:
  $SVC:
    environment:
      CRON_SECRET: \${CRON_SECRET}
      VAPID_PUBLIC_KEY: \${VAPID_PUBLIC_KEY:-}
      VAPID_PRIVATE_KEY: \${VAPID_PRIVATE_KEY:-}
      VAPID_SUBJECT: \${VAPID_SUBJECT:-}
YAML
  echo "==> Criado $OV"
fi

# Se o .env fixa COMPOSE_FILE, o override não é carregado automaticamente: incluí-lo
if $SUDO grep -q '^COMPOSE_FILE=' "$WD/.env" && ! $SUDO grep -q '^COMPOSE_FILE=.*docker-compose.override.yml' "$WD/.env"; then
  $SUDO sed -i 's#^\(COMPOSE_FILE=.*\)$#\1:docker-compose.override.yml#' "$WD/.env"
  echo "==> COMPOSE_FILE ajustado para incluir docker-compose.override.yml"
fi

echo "==> Recriando o contêiner das funções..."
cd "$WD"
if $DOCKER compose version >/dev/null 2>&1; then
  $DOCKER compose up -d --force-recreate "$SVC"
else
  $SUDO docker-compose up -d --force-recreate "$SVC"
fi

sleep 3
C2="$($DOCKER ps --format '{{.Names}}' | grep -E 'edge-functions|functions' | head -1)"
echo "==> Variáveis no contêiner (só presença):"
for v in SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY SUPABASE_DB_URL CRON_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
  if $DOCKER exec "$C2" sh -c "[ -n \"\${$v:-}\" ]" 2>/dev/null; then echo "    ok    $v"; else echo "    FALTA $v"; fi
done

rm -rf /tmp/planiflow-deploy
if [[ -n "$NEW_SECRET" ]]; then
  echo
  echo "Guarde o CRON_SECRET (necessário para agendar as rotinas):"
  echo "  $NEW_SECRET"
fi
echo "==> Concluído no servidor."
REMOTE

echo "==> Copiando para $TARGET (senha SSH)..."
cp "$WORK/functions.tar.gz" "$WORK/planiflow-functions.tar.gz"
cp "$WORK/remote.sh" "$WORK/planiflow-remote.sh"
scp -q "$WORK/planiflow-functions.tar.gz" "$WORK/planiflow-remote.sh" "$TARGET:/tmp/"

echo "==> Executando no servidor (senha SSH; talvez a do sudo)..."
ssh -t "$TARGET" 'bash /tmp/planiflow-remote.sh'

echo
echo "==> Teste a partir daqui:"
URL="$(grep '^VITE_SUPABASE_URL=' "$ROOT/.env.local" | cut -d= -f2-)"
for f in health atomic-transaction renew-fixed-transactions; do
  code="$(curl -s -m 15 -o /dev/null -w '%{http_code}' -X OPTIONS "$URL/functions/v1/$f" || true)"
  echo "    $f -> HTTP $code"
done
code="$(curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST "$URL/functions/v1/renew-fixed-transactions" || true)"
echo "    renew-fixed-transactions sem segredo -> HTTP $code (esperado 401)"
