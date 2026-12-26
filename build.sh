#!/bin/bash
# Build tomocurator locally: one self-contained, statically linked (musl)
# binary with the web UI embedded.
# Usage: ./build.sh [extra cargo build args]
#   ./build.sh                    # static musl binary (default)
#   ./build.sh --host             # dynamic binary against the host glibc

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"

MUSL_TARGET="x86_64-unknown-linux-musl"
TARGET="$MUSL_TARGET"
CARGO_ARGS=()
for a in "$@"; do
    case "$a" in
        --host) TARGET="" ;;
        *) CARGO_ARGS+=("$a") ;;
    esac
done

# 1. Build the frontend (Vite static bundle to frontend/dist)
echo "[build] frontend..."
cd "$ROOT/frontend"
bun install --frozen-lockfile
bun run build

# 2. Copy the built frontend into the backend crate (embedded at compile time)
echo "[build] embed frontend -> backend/frontend-dist"
rm -rf "$ROOT/backend/frontend-dist"
mkdir -p "$ROOT/backend/frontend-dist"
cp -r "$ROOT/frontend/dist/." "$ROOT/backend/frontend-dist/"

# 3. Build the backend release binary (static musl by default)
echo "[build] backend..."
cd "$ROOT/backend"
if [ -n "$TARGET" ]; then
    if command -v rustup &>/dev/null \
        && ! rustup target list --installed 2>/dev/null | grep -qx "$TARGET"; then
        echo "[build] installing Rust target $TARGET..."
        rustup target add "$TARGET"
    fi
    cargo build --release --target "$TARGET" "${CARGO_ARGS[@]}"
    BIN="$ROOT/backend/target/$TARGET/release/tomocurator"
else
    cargo build --release "${CARGO_ARGS[@]}"
    BIN="$ROOT/backend/target/release/tomocurator"
fi

# 4. Ensure the result really is statically linked (portable across distros)
if [ -n "$TARGET" ] && command -v ldd &>/dev/null; then
    # `ldd` exits 1 on non-PIE static executables ("not a dynamic executable"),
    # so capture its output without letting the exit status abort the check.
    ldd_out="$(ldd "$BIN" 2>&1 || true)"
    if ! printf '%s\n' "$ldd_out" | grep -q "statically linked\|not a dynamic executable"; then
        echo "[build] WARNING: $BIN is not fully static:" >&2
        printf '%s\n' "$ldd_out" >&2
        echo "[build] install musl-gcc (e.g. 'sudo apt install musl-tools' / 'sudo dnf install musl-gcc') and rebuild." >&2
        exit 1
    fi
fi

if [ -n "$TARGET" ]; then
    echo "[build] done: $BIN ($(du -h "$BIN" | cut -f1), static musl — runs on any Linux distro)"
else
    echo "[build] done: $BIN ($(du -h "$BIN" | cut -f1), dynamic host-glibc — NOT portable to older glibc)"
fi
