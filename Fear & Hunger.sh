#!/bin/bash
# Fear & Hunger for ArkOS4Clone on the R36S (RK3326, Mali-G31, 1 GB, glibc 2.30).
# Test build 1. Engine: NW.js 0.117.0 arm64 with omka-1337's patch.js.
#
# Card layout (EASYROMS):
#   ports/Fear & Hunger.sh
#   ports/fearandhunger/www/           your game files (decrypted, mono music)
#   ports/fearandhunger/nwjs/          NW.js, nw patched to use /tmp/fnh/ld.so
#   ports/fearandhunger/glibc/         glibc 2.36 from Debian 12
#   ports/fearandhunger/libs.aarch64/  NSS, X11 client libs, etc. from Debian 12
#
# ArkOS has no X11 or Wayland, and NW.js needs one of them, so the game runs
# inside PortMaster's Westonpack. Two ways, picked by mode.txt:
#   wayland  (default) Weston on DRM with the firmware's GL, Chromium on Wayland.
#            The one that works on ArkOS4Clone 20261126.
#   x11      headless Weston + crusty. ANGLE finds no EGL display there: black screen.
# Tuning: FNH_* lines in ports/fearandhunger/settings.txt (see patch.js).
#
# Log: ports/fearandhunger/log.txt

XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
if [ -d "/opt/system/Tools/PortMaster/" ]; then
  controlfolder="/opt/system/Tools/PortMaster"
elif [ -d "/opt/tools/PortMaster/" ]; then
  controlfolder="/opt/tools/PortMaster"
elif [ -d "$XDG_DATA_HOME/PortMaster/" ]; then
  controlfolder="$XDG_DATA_HOME/PortMaster"
else
  controlfolder="/roms/ports/PortMaster"
fi
source "$controlfolder/control.txt"
[ -f "${controlfolder}/mod_${CFW_NAME}.txt" ] && source "${controlfolder}/mod_${CFW_NAME}.txt"
get_controls

GAMEDIR="$(cd "$(dirname "$0")" && pwd)/fearandhunger"
cd "$GAMEDIR" || exit 1
# The logs of the last three sessions stay in oldlogs/, 1 is the newest.
if [ -s log.txt ]; then
  rm -rf oldlogs/3
  for i in 2 1; do [ -d oldlogs/$i ] && mv oldlogs/$i oldlogs/$((i + 1)); done
  mkdir -p oldlogs/1 && mv -f log.txt log-game.txt log-sys.txt oldlogs/1/ 2>/dev/null
fi
> "$GAMEDIR/log.txt" && exec > >(tee "$GAMEDIR/log.txt") 2>&1
echo "Fear & Hunger launch $(date)"
uname -a
echo "CFW=$CFW_NAME DEVICE=$DEVICE_NAME ${DISPLAY_WIDTH}x${DISPLAY_HEIGHT} glibc=$(getconf GNU_LIBC_VERSION)"
free -m

fail() { echo "$*"; pm_message "$*" 2>/dev/null; sleep 8; pm_finish 2>/dev/null; exit 1; }

[ -f www/index.html ] && [ -f www/js/rpg_core.js ] || fail "Game files missing: copy www/ into ports/fearandhunger/"
[ -f nwjs/nw ] || fail "NW.js missing: run prepare_fh_arkos.sh on the Mac again"
[ -f glibc/ld-linux-aarch64.so.1 ] || fail "glibc missing: run prepare_fh_arkos.sh on the Mac again"

# --- the engine into memory, ahead of the game -----------------------------------
# engine.py reads NW.js's 282 MB library while this script is still setting up, and
# locks the part that stays in use. Without that the game stands still for seconds
# while pieces of it come off the card. The Mali driver is on the other card, so it is
# read alongside.
if command -v python3 >/dev/null && [ -f engine.py ]; then
  $ESUDO python3 "$GAMEDIR/engine.py" $$ "$GAMEDIR/nwjs/lib/libnw.so" "$GAMEDIR/engine-pages.txt" &
else
  cat nwjs/lib/libnw.so >/dev/null 2>&1 &
fi
cat nwjs/icudtl.dat nwjs/v8_context_snapshot.bin /usr/local/lib/aarch64-linux-gnu/libEGL.so.1 >/dev/null 2>&1 &

MODE="$( [ -f mode.txt ] && tr -d ' \r\n' < mode.txt )"; MODE="${MODE:-wayland}"
echo "mode: $MODE"

# --- bundled glibc --------------------------------------------------------------
# nw and chrome_crashpad_handler ask for /tmp/fnh/ld.so as their loader.
mkdir -p /tmp/fnh
cp -f glibc/ld-linux-aarch64.so.1 /tmp/fnh/ld.so
chmod 755 /tmp/fnh/ld.so nwjs/nw nwjs/chrome_crashpad_handler 2>/dev/null
# The GPU libraries must be the firmware's (Mali blob in /usr/local/lib/aarch64-linux-gnu
# on ArkOS4Clone). Debian's Mesa libgbm cannot talk to the Mali kbase driver, and with
# it Chromium's GPU process fails and the game falls back to software drawing.
MALI_DIR=/usr/local/lib/aarch64-linux-gnu
for l in libgbm.so.1 libdrm.so.2 libwayland-server.so.0; do
  if [ -f "libs.aarch64/$l" ] && { [ -e "$MALI_DIR/$l" ] || [ -e "/usr/lib/aarch64-linux-gnu/$l" ] || [ -e "/lib/aarch64-linux-gnu/$l" ]; }; then
    mv -f "libs.aarch64/$l" "libs.aarch64/$l.bundled" && echo "using the firmware's $l"
  fi
done
echo "== firmware GPU libs"; ls -l "$MALI_DIR" 2>/dev/null | grep -iE 'mali|egl|gles|gbm'
NW_LIBS="$GAMEDIR/glibc:$MALI_DIR:$GAMEDIR/libs.aarch64:$GAMEDIR/nwjs/lib"

# Every library nw needs, resolved by the bundled loader. Missing ones are fatal.
TRACE="$(LD_LIBRARY_PATH="$NW_LIBS:$LD_LIBRARY_PATH" LD_TRACE_LOADED_OBJECTS=1 nwjs/nw 2>&1)"
echo "== library trace"; echo "$TRACE"
[ -n "$TRACE" ] || fail "nw did not start at all (loader or exec permission problem, see log.txt)"
MISSING="$(echo "$TRACE" | grep 'not found' | awk '{print $1}' | sort -u)"
[ -z "$MISSING" ] || fail "Missing libraries: $(echo $MISSING)"

# --- memory: 1 GB of zstd zram (the dungeons crawl without it) -----------------
if [ "$(awk 'NR>1{n++} END{print n+0}' /proc/swaps)" = "0" ]; then
  [ -e /sys/class/zram-control/hot_add ] || $ESUDO modprobe zram 2>/dev/null
  if [ -e /sys/class/zram-control/hot_add ]; then
    ZID="$($ESUDO cat /sys/class/zram-control/hot_add 2>/dev/null)"
    if [ -n "$ZID" ] && [ -b "/dev/zram$ZID" ]; then
      echo zstd | $ESUDO tee "/sys/block/zram$ZID/comp_algorithm" >/dev/null 2>&1 ||
        echo lz4 | $ESUDO tee "/sys/block/zram$ZID/comp_algorithm" >/dev/null 2>&1
      if echo 1024M | $ESUDO tee "/sys/block/zram$ZID/disksize" >/dev/null 2>&1 &&
         $ESUDO mkswap "/dev/zram$ZID" >/dev/null 2>&1 &&
         $ESUDO swapon -p 100 "/dev/zram$ZID" 2>/dev/null; then
        FNH_ZRAM="$ZID"; echo "zram swap on /dev/zram$ZID"
      fi
    fi
  fi
fi
echo "== swap"; cat /proc/swaps

# --- clocks to max while playing, restored on exit -----------------------------
declare -A OLD_GOV
for g in /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor \
         /sys/class/devfreq/ff400000.gpu/governor /sys/class/devfreq/dmc/governor; do
  if [ -f "$g" ]; then OLD_GOV[$g]="$(cat "$g")"; echo performance | $ESUDO tee "$g" >/dev/null 2>&1; fi
done

# --- Chromium profile in RAM (exFAT has no symlinks; Chromium needs one) -------
PROFILE=/tmp/fearandhunger-profile
# nw runs as root under Weston, so what it leaves here is root's: remove it as root,
# or the last run's profile (and its GPU cache) is reused.
$ESUDO rm -rf "$PROFILE"; mkdir -p "$PROFILE" "$GAMEDIR/www/save"

if [ -z "${SDL_GAMECONTROLLERCONFIG_FILE:-}" ] && [ "${#sdl_controllerconfig}" -lt 100000 ]; then
  export SDL_GAMECONTROLLERCONFIG="$sdl_controllerconfig"
fi

# --- the command Weston runs ----------------------------------------------------
# The MALLOC_ settings: glibc keeps freed memory in up to 32 pools and raises the size
# from which a buffer gets pages of its own to that of the largest one freed, so decoded
# pictures and sound left 100-160 MB of holes behind. With two pools and that size fixed
# at 256 KB, freed buffers go back to the system.
# A small script, so the bundled glibc is only on the library path of nw itself,
# never of Weston or the shell tools.
if [ "$MODE" = "wayland" ]; then OZONE="--ozone-platform=wayland"; else OZONE="--ozone-platform=x11"; fi
GL_ARGS="$(cat gl_args.txt 2>/dev/null)"; GL_ARGS="${GL_ARGS:---use-angle=gles}"
# Tuning for patch.js: FNH_* lines from settings.txt. Westonpack starts the game
# through "sudo env", which drops the environment, so they are written into the
# script it runs.
# Each line is KEY=VALUE, then anything after a # or the first word is a comment.
# The script runs as root, so a value is taken only if it is plain: letters,
# digits, dot, dash, underscore.
FNH_EXPORTS=""
if [ -f settings.txt ]; then
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k%%#*}"; k="$(echo "$k" | tr -d ' \t\r')"
    v="${v%%#*}"; v="$(echo "$v" | tr -d '\r')"; read -r v _ <<< "$v"
    [[ "$k" =~ ^FNH_[A-Z0-9_]+$ ]] || continue
    if [[ "$v" =~ ^[A-Za-z0-9._-]*$ ]]; then
      FNH_EXPORTS="${FNH_EXPORTS}export $k=\"$v\""$'\n'; echo "setting: $k=$v"
    else
      echo "setting ignored: $k (value must be letters, digits, . _ -)"
    fi
  done < settings.txt
fi
cat > /tmp/fnh/run_nw.sh <<EOF
#!/bin/bash
$FNH_EXPORTS
# Game first: EmulationStation and background services stay running, so the
# game's processes (all forked from this one) get a higher priority.
renice -n -10 \$\$ >/dev/null 2>&1 && echo "nw priority: nice -10"
echo "inside weston: DISPLAY=\$DISPLAY WAYLAND_DISPLAY=\$WAYLAND_DISPLAY"
echo "LD_PRELOAD=\$LD_PRELOAD"
echo "LD_LIBRARY_PATH=\$LD_LIBRARY_PATH"
exec env MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=262144 MALLOC_TRIM_THRESHOLD_=262144 \\
  LD_LIBRARY_PATH="$NW_LIBS:\$LD_LIBRARY_PATH" \\
  "$GAMEDIR/nwjs/nw" $OZONE $GL_ARGS \\
  --user-data-dir="$PROFILE" --disk-cache-dir="$PROFILE/cache" \\
  --disk-cache-size=8388608 --media-cache-size=1048576 \\
  --enable-logging=stderr --v=0 \\
  "$GAMEDIR"
EOF
chmod 755 /tmp/fnh/run_nw.sh

# --- Westonpack -----------------------------------------------------------------
weston_dir=/tmp/weston
weston_runtime="weston_pkg_0.2"
if [ ! -f "$controlfolder/libs/${weston_runtime}.squashfs" ]; then
  if [ -f "$controlfolder/harbourmaster" ]; then
    $ESUDO "$controlfolder/harbourmaster" --quiet --no-check runtime_check "${weston_runtime}.squashfs"
  fi
fi
[ -f "$controlfolder/libs/${weston_runtime}.squashfs" ] ||
  fail "Westonpack runtime missing. In PortMaster: Options > Runtime Manager > ${weston_runtime}"
$ESUDO mkdir -p "$weston_dir"
if [[ "$PM_CAN_MOUNT" != "N" ]]; then $ESUDO umount "$weston_dir" 2>/dev/null; fi
$ESUDO mount "$controlfolder/libs/${weston_runtime}.squashfs" "$weston_dir"

${GPTOKEYB2:-$GPTOKEYB} "nw" -c "$GAMEDIR/fearandhunger.gptk" &
pm_platform_helper "$GAMEDIR/nwjs/nw" 2>/dev/null

# Measuring only: screen updates, temperature, throttling, clocks and memory every
# 2 s in log-sys.txt. It stops by itself once the game is gone. FNH_SYSMON=0 in
# settings.txt turns it off.
if [ -f sysmon.py ] && command -v python3 >/dev/null && ! grep -q '^FNH_SYSMON=0' settings.txt 2>/dev/null; then
  $ESUDO nice -n 19 python3 "$GAMEDIR/sysmon.py" "$GAMEDIR/log-sys.txt" >/dev/null 2>&1 &
fi

# About 3.5 minutes in, Chromium starts its on-device AI model service. It loads the
# GPU driver, finds no model, and then sits on 70 MB until the game exits. No
# switch tried turns it off, so it is stopped whenever it shows up. ([.] and [w]
# keep the patterns from matching this loop's own command line.)
$ESUDO nice -n 19 bash -c 'sleep 30
  while pgrep -f "'"$GAMEDIR"'/nwjs/n[w] " >/dev/null; do
    pkill -9 -f "on_device_model[.]mojom" && echo "stopped the on-device model service"
    sleep 5
  done' &

echo "== starting weston ($MODE)"
if [ "$MODE" = "wayland" ]; then
  $ESUDO env $weston_dir/westonwrap.sh drm gl kiosk system \
    PATH="$PATH" SDL_GAMECONTROLLERCONFIG="$SDL_GAMECONTROLLERCONFIG" \
    /bin/bash /tmp/fnh/run_nw.sh
else
  $ESUDO env $weston_dir/westonwrap.sh headless noop kiosk crusty_x11egl \
    PATH="$PATH" SDL_GAMECONTROLLERCONFIG="$SDL_GAMECONTROLLERCONFIG" WAYLAND_DISPLAY= \
    /bin/bash /tmp/fnh/run_nw.sh
fi
echo "weston exited with code $?"

# --- cleanup --------------------------------------------------------------------
# Chromium helpers outlive nw when it is killed: the on-device model service (70 MB,
# one more each session) and the crash handlers. All of them carry the profile or
# this folder on their command line. (The [x] keeps each pattern from matching the
# sudo that runs pkill, whose own command line holds the pattern as typed.)
$ESUDO pkill -9 -f -- "--user-data-dir=${PROFILE%?}[${PROFILE: -1}]" 2>/dev/null
$ESUDO pkill -9 -f "$GAMEDIR/nwjs/chrome_crashpad_handle[r]" 2>/dev/null
$ESUDO pkill -f "$GAMEDIR/sysmon.p[y]" 2>/dev/null
$ESUDO pkill -f "$GAMEDIR/engine.p[y]" 2>/dev/null
$ESUDO $weston_dir/westonwrap.sh cleanup
if [[ "$PM_CAN_MOUNT" != "N" ]]; then $ESUDO umount "$weston_dir" 2>/dev/null; fi
$ESUDO rm -rf "$PROFILE"
for g in "${!OLD_GOV[@]}"; do echo "${OLD_GOV[$g]}" | $ESUDO tee "$g" >/dev/null 2>&1; done
if [ -n "${FNH_ZRAM:-}" ]; then
  $ESUDO swapoff "/dev/zram$FNH_ZRAM" 2>/dev/null
  echo "$FNH_ZRAM" | $ESUDO tee /sys/class/zram-control/hot_remove >/dev/null 2>&1
fi
$ESUDO kill -9 $(pidof gptokeyb gptokeyb2) 2>/dev/null
pm_finish
printf "\033c" > /dev/tty1 2>/dev/null
