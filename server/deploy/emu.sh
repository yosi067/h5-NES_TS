#!/bin/bash
# H5-EMU 連線試玩站的更新和管理。只送 commit 過的內容；帳號和存檔（data/）不會動。
#   server/deploy/emu.sh update            測試、打包、換上去；沒有起來就自己退回上一版
#   server/deploy/emu.sh back              退回上一版（再打一次就換回來）
#   server/deploy/emu.sh invite [admin]    邀請連結，一個連結給一個人（admin：他也能邀請別人）
#   server/deploy/emu.sh people            有哪些人、上次什麼時候來
#   server/deploy/emu.sh link 名字         給進不來的人一個新的登入連結
#   server/deploy/emu.sh kick 名字         把這個人請出去，存檔留著
#   server/deploy/emu.sh logs|stop|start   看紀錄、關站、開站
set -euo pipefail
cd "$(dirname "$0")/../.."
# 哪一台主機、什麼網址，寫在不進 git 的設定檔裡。
SETTINGS=${EMU_SETTINGS:-server/deploy/host.env}
if [ ! -f "$SETTINGS" ]; then echo "還沒有 ${SETTINGS}：照 server/deploy/host.env.example 填一份"; exit 1; fi
. "$SETTINGS"
SSH=$EMU_SSH DIR=$EMU_DIR HOST=$EMU_HOST PORT=$EMU_PORT TLS=$EMU_TLS

# 在主機上執行。swap 把 $1 裡的那一版換上去，換下來的放在 .previous；程式和網站一起換，版本才會一樣。
on() { $SSH "set -euo pipefail; cd $DIR; $TOOLS
$1"; }
TOOLS="HOST=$HOST PORT=$PORT"'
swap() {
  mkdir -p data .going
  for part in app site docker-compose.yml deployed; do
    if [ -e $part ]; then mv $part .going/; fi
    mv "$1/$part" .
  done
  rm -rf .previous "$1"; mv .going .previous
  docker compose up -d --force-recreate 2>&1 | tail -1
  alive
}
alive() {
  want="ok $(cat site/build.txt)"
  for i in $(seq 60); do
    if [ "$(curl -skf -m 3 --resolve "$HOST:$PORT:127.0.0.1" "https://$HOST:$PORT/api/health")" = "$want" ]; then return; fi
    sleep 0.5
  done
  docker compose ps; docker compose logs --tail 20; return 1
}
back() {
  if [ ! -f .previous/deployed ]; then echo "沒有上一版可以退"; exit 1; fi
  mv .previous .return; swap .return
}'
tool() { on "docker compose exec -T emu node --disable-warning=ExperimentalWarning src/main.ts $(printf '%q ' "$@")"; }

# 把 $1 的檔案送到主機的 $2。內容一樣的不重送，送完整份比對；$3 是 tidy 時，多出來的檔案會清掉。
send() {
  ( cd "$1"; find . -type f ! -name .DS_Store -print0 | xargs -0 shasum -a 256 ) | LC_ALL=C sort > "$TMP/want"
  on "mkdir -p '$2'; cd '$2'; find . -type f -print0 | xargs -0 -r sha256sum" | LC_ALL=C sort > "$TMP/have"
  LC_ALL=C comm -23 "$TMP/want" "$TMP/have" | cut -c67- > "$TMP/list"
  echo "  $2：$(wc -l < "$TMP/want" | tr -d ' ') 個檔案，送 $(wc -l < "$TMP/list" | tr -d ' ') 個"
  if [ -s "$TMP/list" ]; then COPYFILE_DISABLE=1 tar cz --no-xattrs -C "$1" -T "$TMP/list" | on "tar xz -U -C '$2'"; fi
  if [ "${3:-}" = tidy ]; then
    LC_ALL=C comm -13 <(cut -c67- "$TMP/want" | LC_ALL=C sort) <(cut -c67- "$TMP/have" | LC_ALL=C sort) | tr '\n' '\0' | on "cd '$2'; xargs -0 -r rm -f"
  fi
  on "cd '$2'; sha256sum -c --quiet -" < "$TMP/want"
}

# 設定填進去再送，在主機上直接打 docker compose 也會是對的。
compose() { sed -e "s|\${EMU_HOST}|$HOST|" -e "s|\${EMU_PORT}|$PORT|" -e "s|\${EMU_TLS}|$TLS|" server/deploy/docker-compose.yml; }

update() {
  local dirty; dirty=$(git status --porcelain)
  if [ -n "$dirty" ]; then echo "還有沒 commit 的改動，先 commit："; echo "$dirty"; exit 1; fi
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  echo "● 測試伺服器、打包網站"
  ( cd server; npm run -s check; npm test > "$TMP/test" 2>&1 || { cat "$TMP/test"; exit 1; } ) & local tests=$!
  npm run -s build:online > "$TMP/build" 2>&1 || { cat "$TMP/build"; exit 1; }
  tail -1 "$TMP/build"
  wait $tests
  mkdir -p "$TMP/app" "$TMP/games"
  cp -R server/src server/pages server/package.json server/package-lock.json "$TMP/app/"
  ( cd "$TMP/app"; npm ci --silent --omit=dev --ignore-scripts --no-audit --no-fund )
  node -e 'for (const { file } of JSON.parse(fs.readFileSync("dist-online/roms.json", "utf8")).roms) fs.cpSync(`roms/${file}`, `${process.argv[1]}/${file}`, { mode: fs.constants.COPYFILE_FICLONE })' "$TMP/games"

  echo "● 送到主機，比對"
  # 先照現在這一版放一份（硬連結，不佔空間），只補上不一樣的。
  on 'rm -rf .incoming; mkdir -p .incoming games; for part in app site; do if [ -d $part ]; then cp -al $part .incoming/; fi; done'
  send "$TMP/games" games
  send "$TMP/app" .incoming/app tidy
  send dist-online .incoming/site tidy
  compose | on 'cat > .incoming/docker-compose.yml; docker compose -f .incoming/docker-compose.yml pull -q'
  echo "$(cat dist-online/build.txt) $(git branch --show-current) $(date -u +%FT%TZ)" | on 'cat > .incoming/deployed'

  echo "● 換上去"
  on 'swap .incoming || { echo "沒有起來，退回上一版"; back; exit 1; }; cat deployed'
  outside
}

# 從外面看：是不是這一版；沒登入的人什麼都拿不到，Cloudflare 也沒有留副本。
outside() {
  local url="https://$HOST" want game code; want="ok $(cat dist-online/build.txt)"
  echo "● 從外面看"
  if [ "$(curl -s -m 15 "$url/api/health")" != "$want" ]; then echo "外面還看不到這一版（DNS 或入口還沒設好？）"; return; fi
  game=$(node -p 'encodeURIComponent(JSON.parse(fs.readFileSync("dist-online/roms.json", "utf8")).roms[0].file)')
  for path in "" roms.json "roms/$game"; do
    code=$(curl -s -m 15 -o /dev/null -w '%{http_code}' "$url/$path")
    if [ "$code" != 401 ]; then echo "沒登入也拿得到 /${path}（${code}），先關站檢查：server/deploy/emu.sh stop"; exit 1; fi
  done
  echo "${want}，要登入才進得去"
}

case "${1:-}" in
  update) update ;;
  back) on 'back; cat deployed' ;;
  invite|people) tool "$@" ;;
  link|kick) if [ -z "${2:-}" ]; then echo "要給名字：emu.sh $1 名字"; exit 1; fi; tool "$@" ;;
  logs) on 'docker compose logs --tail 100' ;;
  stop|start) on "docker compose $1" ;;
  *) sed -nE '2,/^set /s/^# ?//p' server/deploy/emu.sh ;;
esac
