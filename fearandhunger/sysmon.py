#!/usr/bin/env python3
# Fear & Hunger port: what the handheld itself is doing while the game runs, one
# line every 2 s in log-sys.txt. Measuring only; the game never reads it. Started
# and stopped by "Fear & Hunger.sh"; FNH_SYSMON=0 in settings.txt turns it off.
#
# Columns:
#   flips    screen updates per second (the display's buffer address changing)
#   gap      longest time in ms the picture stood still in those 2 s
#   temp     SoC / GPU temperature in C
#   cool     thermal throttling steps for CPU, GPU, memory (0 = none)
#   cpu gpu dmc   clocks in MHz; gpu also shows its busy percent
#   busy     all four cores, percent of one core (400 = everything)
#   nw       the game's processes, percent of one core
#   avail    memory still available, MB; swap = MB in zram; swpio = pages/s in/out
#   mem      the game's own memory in RAM, MB; swapped = more of it in zram
#   gmem     the game's GPU memory, MB (on this board GPU memory is RAM too)
#   procs    number of game processes; odm = Chromium on-device model helpers
import os, sys, time

out = open(sys.argv[1], 'w', buffering=1)
SUMMARY = '/sys/kernel/debug/dri/0/summary'
GPU_MEM = '/sys/kernel/debug/mali0/gpu_memory'


def rd(path, default=''):
    try:
        with open(path) as f:
            return f.read().strip()
    except Exception:
        return default


# Read a hundred times a second, so the file stays open: opening it each time took
# eight times as long as reading it.
try:
    summary = os.open(SUMMARY, os.O_RDONLY)
except OSError:
    summary = None


def flip_addr():
    if summary is None:
        return None
    try:
        s = os.pread(summary, 4096, 0)
    except OSError:
        return None
    i = s.find(b'addr: ')
    return s[i + 6:i + 24] if i >= 0 else None


def game_procs():
    pids, odm = [], 0
    for d in os.listdir('/proc'):
        if not d.isdigit():
            continue
        try:
            with open('/proc/' + d + '/cmdline', 'rb') as f:
                cmd = f.read()
        except Exception:
            continue
        # nw itself, its helpers (all run as /proc/self/exe with this game's profile)
        # and the crash handlers; not the shell loops that name them.
        exe = cmd.split(b'\0', 1)[0]
        if b'fearandhunger' in cmd and (exe.endswith(b'/nwjs/nw') or exe == b'/proc/self/exe' or
                                        exe.endswith(b'/nwjs/chrome_crashpad_handler')):
            pids.append(d)
            if b'on_device_model' in cmd:
                odm += 1
    return pids, odm


def proc_ticks(pids):
    t = {}
    for p in pids:
        try:
            with open('/proc/' + p + '/stat') as f:
                s = f.read()
            s = s[s.rfind(')') + 2:].split()
            t[p] = int(s[11]) + int(s[12])
        except Exception:
            pass
    return t


def mem_mb(pids):
    # Private memory only (RssAnon + RssShmem), and what of it went to swap. VmRSS
    # would count the 300 MB of libnw.so once per process.
    own = swapped = 0
    for p in pids:
        for line in rd('/proc/' + p + '/status').splitlines():
            if line.startswith(('RssAnon:', 'RssShmem:')):
                own += int(line.split()[1])
            elif line.startswith('VmSwap:'):
                swapped += int(line.split()[1])
    return own // 1024, swapped // 1024


def gpu_mb(pids):
    pages = 0
    for line in rd(GPU_MEM).splitlines():
        f = line.split()
        if len(f) == 4 and f[0].startswith('kctx') and f[2] in pids:
            pages += int(f[3])
    return pages * 4 // 1024


def cpu_total():
    f = rd('/proc/stat').splitlines()[0].split()[1:]
    v = [int(x) for x in f]
    return sum(v), v[3] + v[4]


def vm(keys):
    r = {}
    for line in rd('/proc/vmstat').splitlines():
        k, _, v = line.partition(' ')
        if k in keys:
            r[k] = int(v)
    return r


def meminfo():
    m = {}
    for line in rd('/proc/meminfo').splitlines():
        k, _, v = line.partition(':')
        m[k] = int(v.split()[0])
    return m


def mhz(path):
    v = rd(path, '0')
    try:
        return str(int(v) // (1000 if int(v) < 10 ** 7 else 1000000))
    except ValueError:
        return '?'


HZ = os.sysconf('SC_CLK_TCK')
started = time.time()
seen_game = False
last_game = time.time()
prev_addr, last_flip = None, time.monotonic()
flips, gap = 0, 0.0
tot0, idle0 = cpu_total()
pids, odm = game_procs()
ticks0 = proc_ticks(pids)
vm0 = vm(('pswpin', 'pswpout'))
t_line = time.monotonic()

while True:
    now = time.monotonic()
    a = flip_addr()
    if a is not None and a != prev_addr:
        if prev_addr is not None:
            flips += 1
            gap = max(gap, now - last_flip)
            last_flip = now
        prev_addr = a
    if now - t_line >= 2.0:
        dt = now - t_line
        t_line = now
        gap = max(gap, now - last_flip)
        tot1, idle1 = cpu_total()
        busy = 400.0 * (1 - (idle1 - idle0) / max(1, tot1 - tot0))
        tot0, idle0 = tot1, idle1
        pids, odm = game_procs()
        ticks1 = proc_ticks(pids)
        # Only processes seen both times: one that ended or started in between
        # would count its whole life.
        nw = 100.0 * sum(v - ticks0[p] for p, v in ticks1.items() if p in ticks0) / HZ / dt
        ticks0 = ticks1
        vm1 = vm(('pswpin', 'pswpout'))
        swin = (vm1.get('pswpin', 0) - vm0.get('pswpin', 0)) / dt
        swout = (vm1.get('pswpout', 0) - vm0.get('pswpout', 0)) / dt
        vm0 = vm1
        m = meminfo()
        gl = rd('/sys/class/devfreq/ff400000.gpu/load', '?@0Hz')
        gbusy, _, gf = gl.partition('@')
        try:
            gf = str(int(gf.rstrip('Hz')) // 1000000)
        except ValueError:
            gf = '?'
        temps = '/'.join(str(int(rd('/sys/class/thermal/thermal_zone%d/temp' % i, '0')) // 1000) for i in (0, 1))
        cool = ','.join(rd('/sys/class/thermal/cooling_device%d/cur_state' % i, '?') for i in (0, 1, 2))
        out.write('%s flips=%d gap=%d temp=%s cool=%s cpu=%s gpu=%s%%@%s dmc=%s busy=%d nw=%d '
                  'avail=%d swap=%d swpio=%d/%d mem=%d swapped=%d gmem=%d procs=%d odm=%d\n' % ((
                      time.strftime('%H:%M:%S'), round(flips / dt), gap * 1000, temps, cool,
                      mhz('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq'), gbusy, gf,
                      mhz('/sys/class/devfreq/dmc/cur_freq'), busy, nw,
                      m.get('MemAvailable', 0) // 1024, (m.get('SwapTotal', 0) - m.get('SwapFree', 0)) // 1024,
                      swin, swout) + mem_mb(pids) + (gpu_mb(pids), len(pids), odm)))
        flips, gap = 0, 0.0
        if pids:
            seen_game, last_game = True, time.time()
        # Never outlive the game: gone for 20 s after it was seen, or never seen in
        # 3 minutes, or 6 hours in all.
        if (seen_game and time.time() - last_game > 20) or (not seen_game and time.time() - started > 180) \
                or time.time() - started > 6 * 3600:
            break
    time.sleep(0.01)
