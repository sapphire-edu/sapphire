#!/usr/bin/env bash
# Deploy the API binary to an already configured Sapphire service. The database lives separately.
set -euo pipefail
host="${1:?usage: deploy.sh user@vps [prebuilt-linux-binary]}"
target=x86_64-unknown-linux-musl
if [[ $# == 2 ]]; then
    binary=$2
elif [[ $# == 1 ]]; then
    cd "$(dirname "$0")"
    cargo zigbuild --locked --release --target "$target"
    binary="${CARGO_TARGET_DIR:-target}/$target/release/sapphire-api"
else
    echo 'usage: deploy.sh user@vps [prebuilt-linux-binary]' >&2
    exit 2
fi
[[ -f "$binary" && -r "$binary" ]] || { echo "Cannot read binary: $binary" >&2; exit 1; }
ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2)
if [[ $(uname -s) == Darwin ]]; then
    ssh_options+=(-o UseKeychain=yes)
fi
ssh -T "${ssh_options[@]}" "$host" 'sudo -n /usr/local/sbin/install-sapphire-api' < "$binary"
