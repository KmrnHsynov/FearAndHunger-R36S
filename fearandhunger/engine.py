#!/usr/bin/env python3
# Fear & Hunger port: reads the engine into memory and keeps the part in use there.
# Started by "Fear & Hunger.sh" with its own process id; ends when that is gone.
#
# NW.js is one 282 MB library. Left alone, its code comes off the card in small pieces
# whenever it is first needed, or needed again after the kernel dropped it to make
# room, and the game stands still meanwhile: seconds after a cold start, and again at
# the first menu a minute later. engine-pages.txt lists the 61 MB that stay in use from
# the title on (load screen, map, menus, a fight, saving), measured page by page on the
# handheld. Those are read and locked first; then the rest is read once, for the start.
import ctypes, mmap, os, sys, time

parent, lib, pages = sys.argv[1:4]
fd = os.open(lib, os.O_RDONLY)
size = os.fstat(fd).st_size


def read(start, end):
    while start < end:
        got = len(os.pread(fd, min(1 << 20, end - start), start))
        if not got:
            break
        start += got


ranges = []
try:
    with open(pages) as f:
        # First line: the size of the library the list was made for. Then first page and
        # count, in 4 KB pages.
        if int(f.readline()) == size:
            ranges = [tuple(int(n) * 4096 for n in line.split()) for line in f if line.strip()]
except (OSError, ValueError):
    ranges = []

if ranges:
    libc = ctypes.CDLL(None, use_errno=True)
    libc.mmap.restype = ctypes.c_void_p
    libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
    libc.mlock.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    base = libc.mmap(None, size, mmap.PROT_READ, mmap.MAP_SHARED, fd, 0)
    if base in (None, ctypes.c_void_p(-1).value):
        ranges = []

locked = i = 0
while i < len(ranges):
    # Neighbours less than 128 KB apart are read in one go: quicker than skipping.
    j = i
    while j + 1 < len(ranges) and ranges[j + 1][0] - sum(ranges[j]) < 1 << 17:
        j += 1
    read(ranges[i][0], min(size, sum(ranges[j])))
    for start, length in ranges[i:j + 1]:
        if libc.mlock(base + start, min(length, size - start)) == 0:
            locked += length
    i = j + 1
print('engine: %d MB of its code kept in memory' % (locked >> 20), flush=True)

read(0, size)
os.close(fd)
while locked and os.path.exists('/proc/' + parent):
    time.sleep(2)
