#!/bin/zsh
cd -- "$(dirname -- "$0")"
if ! command -v node >/dev/null 2>&1; then
  print 'Node.js 22 이상을 설치한 뒤 다시 실행해주세요.'
  read '?엔터를 누르면 닫아요.'
  exit 1
fi
print '브라우저에서 http://localhost:4317 을 여세요.'
print '종료하려면 이 창에서 Control+C를 누르세요.'
node server.mjs
