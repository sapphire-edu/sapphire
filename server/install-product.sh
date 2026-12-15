#!/usr/bin/env bash
# Installed root-owned on the VPS and used as the deploy key's forced command.
set -euo pipefail
umask 022

root=/srv/sapphire-product
keep=3
limit=$((128 * 1024 * 1024))
expanded=$((64 * 1024 * 1024))
exec 9>/run/lock/sapphire-product-deploy.lock
flock 9

install -d -m 755 -o root -g root "$root"

upload=$(mktemp "$root/.upload.XXXXXXXX")
release=$(mktemp -d "$root/.release.XXXXXXXX")
link=$root/.current.new
trap 'rm -f -- "$upload" "$link"; rm -rf -- "$release"' EXIT

head -c "$((limit + 1))" > "$upload"
if [[ $(stat -c %s "$upload") -gt $limit ]]; then
    echo "Expected a tarball under $limit bytes" >&2
    exit 1
fi
if ! tar -tzf "$upload" > /dev/null 2>&1; then
    echo 'Expected a readable gzipped tarball on stdin' >&2
    exit 1
fi
if tar --numeric-owner -tzf "$upload" 2>/dev/null | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
    echo 'The tarball contains absolute or parent paths' >&2
    exit 1
fi
size=$(tar --numeric-owner -tzvf "$upload" 2>/dev/null | awk '{ total += $3 } END { printf "%d", total }')
if (( size > expanded )); then
    echo "The tarball expands to $size bytes, over the $expanded limit" >&2
    exit 1
fi

tar -xzf "$upload" -C "$release" --no-same-owner --no-same-permissions --warning=no-unknown-keyword
find "$release" -name '._*' -delete
written=$(du -sb "$release" | cut -f1)
if (( written > expanded )); then
    echo "The tarball wrote $written bytes, over the $expanded limit" >&2
    exit 1
fi
if [[ ! -f $release/product.html ]]; then
    echo 'The tarball does not contain product.html' >&2
    exit 1
fi
if [[ -n $(find "$release" -type l -print -quit) ]]; then
    echo 'The tarball contains symlinks' >&2
    exit 1
fi

chown -R root:root "$release"
chmod -R u=rwX,go=rX "$release"

if [[ -d $root/current ]] && diff -rq "$root/current" "$release" > /dev/null 2>&1; then
    echo 'The product page is unchanged.'
    exit 0
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
while [[ -e $root/$stamp || -L $root/$stamp ]]; do
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    sleep 1
done
mv -T "$release" "$root/$stamp"
ln -s "$root/$stamp" "$link"
mv -fT "$link" "$root/current"
echo "Staged the product page in $root/$stamp."

current=$(readlink -f "$root/current")
releases=()
for path in "$root"/*/; do
    path=${path%/}
    [[ ${path##*/} =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
    releases+=("$path")
done
if (( ${#releases[@]} > keep )); then
    while IFS= read -r outdated; do
        [[ $outdated == "$current" ]] && continue
        rm -rf -- "$outdated"
    done < <(printf '%s\n' "${releases[@]}" | sort -r | tail -n +$((keep + 1)))
fi

if systemctl is-active --quiet caddy; then
    if ! systemctl reload caddy; then
        echo 'The release is staged but Caddy did not reload.' >&2
        exit 1
    fi
    echo 'Caddy reloaded.'
fi
