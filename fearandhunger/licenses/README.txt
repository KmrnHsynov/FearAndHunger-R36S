What is in a build of this port, and under what terms.

The port's own files - the launcher, patch.js, package.json, settings.txt,
gl_args.txt, mode.txt, sysmon.py, the gptk mapping and tools/ - are MIT, see
LICENSE-port.txt in the port folder (LICENSE at the top of the repository).
They started as omka-1337's FearAndHunger-PortMaster.

The engine is NW.js: Chromium and Node.js, downloaded from nwjs.io by
prepare_fh_arkos.sh. It is unmodified except that the loader path inside nw and
chrome_crashpad_handler is changed to /tmp/fnh/ld.so, and that the locale packs
other than en-US, the SwiftShader software renderer and the Vulkan loader are
deleted. Its licence and those of everything it bundles ship with it at
nwjs/credits.html.

glibc/ holds glibc 2.36, libgcc and libstdc++ from Debian 12 (bookworm) arm64,
unmodified, because ArkOS has glibc 2.30 and NW.js needs a newer one. glibc is
LGPL-2.1; libgcc and libstdc++ are GPL-3 with the GCC Runtime Library Exception.

libs.aarch64/ holds the libraries Chromium needs and the firmware does not have.
They are the stock Debian bookworm arm64 binaries, unmodified, each a separate
shared object that can be replaced by dropping another file over it. Several are
LGPL (gnutls, atk, at-spi, idn2, unistring, gmp) and two are MPL (nss, nspr).

MANIFEST.txt in glibc/ and in libs.aarch64/ names the exact Debian package and
version every file came from, and its source package, which is where the sources
live.

The music is re-encoded on the PC with ffmpeg or vorbis-tools during the build;
nothing of those tools is part of the port.

Nothing of Fear & Hunger is distributed here. The game is a paid title and its
files come from the player's own copy.
