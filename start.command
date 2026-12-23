#!/bin/bash
cd "$(dirname "$0")"
export PORT=${PORT:-8081}
open "http://localhost:$PORT" &
exec node server.mjs
