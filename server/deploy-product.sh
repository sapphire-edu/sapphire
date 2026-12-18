#!/usr/bin/env bash
# Stage the product page on an already configured Sapphire web root. Only the runtime files are sent.
set -euo pipefail
host="${1:?usage: deploy-product.sh user@vps}"
cd "$(dirname "$0")/.."
files=(product.html 404.html css/tokens.css css/v2/tokens.css css/product.css css/vendor js/product-theme.js js/product.js favicon.png docs/screenshots)
for file in "${files[@]}"; do
    [[ -r $file ]] || { echo "Cannot read $file" >&2; exit 1; }
done
ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2)
if [[ $(uname -s) == Darwin ]]; then
    ssh_options+=(-o UseKeychain=yes)
fi
COPYFILE_DISABLE=1 tar -czf - "${files[@]}" | ssh -T "${ssh_options[@]}" "$host" 'sudo -n /usr/local/sbin/install-sapphire-product'
