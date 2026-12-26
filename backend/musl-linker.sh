#!/bin/sh
# Link x86_64-unknown-linux-musl with the rust-lld shipped inside the active
# Rust toolchain (no separate lld package needed; works locally and in CI).
# rustc passes `-flavor gnu` itself because the target sets
# `linker-flavor=ld.lld` in .cargo/config.toml.
set -e
SYSROOT=$(rustc --print sysroot)
HOST=$(rustc -vV | awk '/^host: /{print $2}')
exec "$SYSROOT/lib/rustlib/$HOST/bin/rust-lld" "$@"
