#!/usr/bin/env bash
# Builds a Fear & Hunger port folder for ArkOS4Clone on the R36S. Run it on a Mac
# or a Linux PC, from a copy of this repository.
#
# Usage:
#   bash prepare_fh_arkos.sh "/path/to/Fear & Hunger"
#   (the game folder from Steam or itch: the one that contains www/)
#
# What it does:
#   1. Copies the port's own files (launcher, patch.js, settings, tools) from this
#      repository. They started as omka-1337/FearAndHunger-PortMaster (MIT).
#   2. Downloads NW.js 0.117.0 for linux-arm64 and checks its SHA-256.
#   3. Downloads the libraries NW.js needs from Debian 12 (bookworm) arm64,
#      plus glibc 2.36, because ArkOS has glibc 2.30. Each package is checked
#      against Debian's index and listed in MANIFEST.txt next to its files.
#   4. Points the nw and crashpad binaries at the bundled loader (/tmp/fnh/ld.so).
#   5. Copies your www/, decrypts the assets and folds the music to mono.
# Result: ./ports_out/Fear & Hunger.sh and ./ports_out/fearandhunger/
#
# Needs: curl, ar, tar, gzip, python3 (all on macOS), and ffmpeg for the audio
# step (brew install ffmpeg). Without ffmpeg the music stays stereo.

set -euo pipefail
trap 'echo "FAILED at line $LINENO (exit $?)" >&2' ERR
export COPYFILE_DISABLE=1

HERE="$(cd "$(dirname "$0")" && pwd)"
GAME="${1:?give the Fear & Hunger game folder (the one that contains www/)}"
OUT="$HERE/ports_out"
PORT="$OUT/fearandhunger"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
DEB_MIRROR="${DEB_MIRROR:-https://deb.debian.org/debian}"
NW_VERSION="v0.117.0"
NW_SHA256="7d8cc1891ada76aa1d0e121e237ad7627182fd6fd5ae92ac2e2bafb708962f9c"

# The port's own files, as they sit under fearandhunger/ in this repository.
PORT_FILES="patch.js package.json gl_args.txt settings.txt mode.txt sysmon.py
engine.py engine-pages.txt fearandhunger.gptk libs.aarch64-README.txt licenses/README.txt
tools/decrypt_assets.py tools/optimize_audio.py"

for t in curl ar tar gzip python3; do
    command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 1; }
done
if command -v sha256sum >/dev/null; then SHA256() { sha256sum "$1" | awk '{print $1}'; }
else SHA256() { shasum -a 256 "$1" | awk '{print $1}'; }; fi

[ -f "$GAME/www/index.html" ] || { echo "No www/index.html in $GAME" >&2; exit 1; }
[ -f "$HERE/Fear & Hunger.sh" ] || { echo "Put 'Fear & Hunger.sh' next to this script" >&2; exit 1; }
for f in $PORT_FILES ../LICENSE; do
    [ -f "$HERE/fearandhunger/$f" ] ||
        { echo "missing fearandhunger/$f: run this from a full copy of the repository" >&2; exit 1; }
done

echo "== 1/6 port files"
rm -rf "$OUT"; mkdir -p "$PORT/tools" "$PORT/licenses"
for f in $PORT_FILES; do cp "$HERE/fearandhunger/$f" "$PORT/$f"; done
cp "$HERE/LICENSE" "$PORT/LICENSE-port.txt"

echo "== 2/6 NW.js $NW_VERSION arm64 (about 120 MB download)"
curl -fL --progress-bar -o "$TMP/nwjs.tar.gz" \
    "https://dl.nwjs.io/${NW_VERSION}/nwjs-${NW_VERSION}-linux-arm64.tar.gz"
[ "$(SHA256 "$TMP/nwjs.tar.gz")" = "$NW_SHA256" ] || { echo "NW.js checksum mismatch" >&2; exit 1; }
tar -xzf "$TMP/nwjs.tar.gz" -C "$TMP"
mkdir -p "$PORT/nwjs"
cp -R "$TMP/nwjs-${NW_VERSION}-linux-arm64/." "$PORT/nwjs/"
find "$PORT/nwjs/locales" -type f ! -name 'en-US.pak*' -delete
rm -rf "$PORT/nwjs/swiftshader"
rm -f "$PORT/nwjs/lib/libvk_swiftshader.so" "$PORT/nwjs/lib/libvulkan.so.1" \
      "$PORT/nwjs/lib/vk_swiftshader_icd.json" "$PORT/nwjs/nw_200_percent.pak"

echo "== 3/6 Debian 12 libraries and glibc 2.36"
curl -fsSL -o "$TMP/Packages.gz" "$DEB_MIRROR/dists/bookworm/main/binary-arm64/Packages.gz"
gzip -dc "$TMP/Packages.gz" > "$TMP/Packages"
fetch_deb() {   # $1 = package name; unpacks into $TMP/root
    local stanza file sha
    stanza="$(awk -v p="Package: $1" 'BEGIN{RS="";FS="\n"} $1==p{print; exit}' "$TMP/Packages")"
    file="$(printf '%s\n' "$stanza" | sed -n 's/^Filename: //p')"
    sha="$(printf '%s\n' "$stanza" | sed -n 's/^SHA256: //p')"
    [ -n "$file" ] || { echo "package $1 not in the Debian index" >&2; exit 1; }
    curl -fsSL -o "$TMP/$1.deb" "$DEB_MIRROR/$file"
    [ "$(SHA256 "$TMP/$1.deb")" = "$sha" ] || { echo "checksum mismatch: $1" >&2; exit 1; }
    mkdir -p "$TMP/x/$1" "$TMP/root/$1" "$TMP/manifest"
    # One line for MANIFEST.txt: package, version and the source package it was built
    # from (Debian leaves Source out when it has the package's own name).
    printf '%s\n' "$stanza" | awk -v p="$1" '
        /^Version: /{v=substr($0,10)} /^Source: /{s=substr($0,9)}
        END{if(s=="")s=p; print p " " v ", from the Debian source package " s}' > "$TMP/manifest/$1"
    ( cd "$TMP/x/$1" && ar x "../../$1.deb" && tar -xf data.tar.* -C "$TMP/root/$1" )
}
GLIBC_PKGS="libc6 libgcc-s1 libstdc++6"
LIB_PKGS="libatk1.0-0 libatspi2.0-0 libavahi-client3 libavahi-common3 libcups2 libcom-err2
libgmp10 libgnutls30 libkeyutils1 libgssapi-krb5-2 libk5crypto3 libkrb5-3 libkrb5support0
libbsd0 libdrm2 libffi8 libidn2-0 libmd0 libtasn1-6 libunistring2 libx11-6 libxau6 libxcb1
libxcomposite1 libxdamage1 libxdmcp6 libxext6 libxfixes3 libxi6 libxinerama1 libxkbcommon0
libxrandr2 libxrender1 libxshmfence1 libxtst6 libgbm1 libhogweed6 libnettle8 libnspr4 libnss3
libssl3 libp11-kit0 libsqlite3-0 libwayland-server0 zlib1g"
for p in $GLIBC_PKGS $LIB_PKGS; do printf '  %s\n' "$p"; fetch_deb "$p"; done

# Flatten to real files (the card is exFAT: no symlinks). cp -L follows each link,
# so every name the loader may ask for exists as a plain file.
flatten() {   # $1 = dest, rest = packages
    local dest="$1"; shift; mkdir -p "$dest"
    for p in "$@"; do
        find "$TMP/root/$p" \( -type f -o -type l \) -name '*.so*' ! -path '*/gconv/*' \
            ! -path '*/audit/*' -print0 |
        while IFS= read -r -d '' f; do
            n="$(basename "$f")"
            case "$n" in *.so) case "$n" in libnss*|libnspr*|libplc*|libplds*|libsmime*|libsoftokn*|libfreebl*|libssl3*) ;; *) continue ;; esac ;; esac
            [ -e "$dest/$n" ] || cp -L "$f" "$dest/$n" 2>/dev/null || true
        done
    done
}
flatten "$PORT/glibc" $GLIBC_PKGS
flatten "$PORT/libs.aarch64" $LIB_PKGS
LDSO="$(find "$TMP/root/libc6" -name 'ld-linux-aarch64.so.1' | head -n1)"
cp -L "$LDSO" "$PORT/glibc/ld-linux-aarch64.so.1"
echo "  glibc: $(ls "$PORT/glibc" | wc -l | tr -d ' ') files, libs.aarch64: $(ls "$PORT/libs.aarch64" | wc -l | tr -d ' ') files"
manifest() {   # $1 = dest, rest = packages
    local dest="$1"; shift
    { echo "Unmodified files from these Debian 12 (bookworm) arm64 packages."
      echo "Their sources: https://sources.debian.org/ under the source package name."
      echo
      for p in "$@"; do cat "$TMP/manifest/$p"; done; } > "$dest/MANIFEST.txt"
}
manifest "$PORT/glibc" $GLIBC_PKGS
manifest "$PORT/libs.aarch64" $LIB_PKGS

echo "== 4/6 point nw and chrome_crashpad_handler at /tmp/fnh/ld.so"
# Chromium starts its GPU and renderer processes by re-running its own binary, so
# a loader on the command line would be lost after the first process. The ELF's
# own interpreter path is changed instead. The launcher copies the bundled loader
# to /tmp/fnh/ld.so before each start.
python3 - "$PORT/nwjs/nw" "$PORT/nwjs/chrome_crashpad_handler" <<'PY'
import struct, sys
NEW = b"/tmp/fnh/ld.so"
for path in sys.argv[1:]:
    with open(path, "r+b") as f:
        d = bytearray(f.read())
        assert d[:4] == b"\x7fELF" and d[4] == 2 and d[5] == 1, path + ": not a 64-bit LE ELF"
        assert struct.unpack_from("<H", d, 18)[0] == 183, path + ": not aarch64"
        phoff = struct.unpack_from("<Q", d, 32)[0]
        phentsize, phnum = struct.unpack_from("<HH", d, 54)
        done = False
        for i in range(phnum):
            o = phoff + i * phentsize
            p_type = struct.unpack_from("<I", d, o)[0]
            if p_type == 3:  # PT_INTERP
                off = struct.unpack_from("<Q", d, o + 8)[0]
                size = struct.unpack_from("<Q", d, o + 32)[0]
                old = bytes(d[off:off + size]).rstrip(b"\0")
                assert len(NEW) + 1 <= size, "interpreter slot too small"
                d[off:off + size] = NEW + b"\0" * (size - len(NEW))
                done = True
                print(f"  {path.split('/')[-1]}: {old.decode()} -> {NEW.decode()}")
        assert done, path + ": no PT_INTERP"
        f.seek(0); f.write(d)
PY
chmod +x "$PORT/nwjs/nw" "$PORT/nwjs/chrome_crashpad_handler" "$PORT/glibc/ld-linux-aarch64.so.1"

echo "== 5/6 game files"
mkdir -p "$PORT/www"
cp -R "$GAME/www/." "$PORT/www/"
find "$PORT" -name '._*' -delete -o -name '.DS_Store' -delete
python3 "$PORT/tools/decrypt_assets.py" "$PORT/www" || echo "  (decrypt step skipped: see message above)"
if command -v ffmpeg >/dev/null || { command -v oggdec >/dev/null && command -v oggenc >/dev/null; }; then
    python3 "$PORT/tools/optimize_audio.py" "$PORT/www/audio" --inplace
else
    echo "  no ffmpeg: music left stereo. 'brew install ffmpeg' and run this again to fix."
fi

echo "== 6/6 launcher"
cp "$HERE/Fear & Hunger.sh" "$OUT/Fear & Hunger.sh"
du -sh "$PORT" | awk '{print "  port folder: " $1}'
echo
echo "Done. Copy 'Fear & Hunger.sh' and 'fearandhunger/' from $OUT into ports on the card."
echo "If the game is already there, copy its fearandhunger/www/save to a safe place first:"
echo "replacing the folder on a Mac deletes the old one, saves included."
