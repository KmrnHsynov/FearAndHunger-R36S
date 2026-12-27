# Fear & Hunger for the R36S (ArkOS)

A port of Fear & Hunger (RPG Maker MV) to the R36S handheld running ArkOS. The game
runs on NW.js inside PortMaster's Weston runtime, with an engine layer tuned for the
R36S's RK3326 chip and 1 GB of RAM.

It is based on omka-1337's
[FearAndHunger-PortMaster](https://github.com/omka-1337/FearAndHunger-PortMaster) (MIT),
which targets ROCKNIX. This version adds what ArkOS needs (a newer glibc, Weston, the
Mali GPU driver) and a long list of speed and memory fixes.

> [!IMPORTANT]
> Fear & Hunger is a paid game by Miro Haverinen. Nothing of it is in this repository:
> you build the port from your own copy of the game (Steam or itch.io).

## Status

Tested on an R36S with ArkOS4Clone 20261126. Other RK3326 handhelds on ArkOS may work,
but have not been tried.

Frame rate on the device's screen (the target is 30):

- Most maps: 35–47 fps.
- A busy dungeon map with 360 events: 27–29 fps, with dips to 20–25 (the original port: 9–16).
- The later areas with fog and screen effects: 30–45 fps. Ten maps too slow for the screen
  effects are drawn without them.
- Fights: 33–47 fps, with a slower second or two as each fight starts.
- Menus: 30 fps, on purpose, to keep the handheld cool.

Maps, fights and menus were measured over a 74-minute session. The later areas and some of
the fights were measured in short test runs only.

## What you need

- **The handheld:** an R36S with ArkOS and PortMaster (ArkOS comes with it). The port
  uses PortMaster's Weston runtime, `weston_pkg_0.2`. The launcher downloads it at the
  first start if the handheld is on Wi-Fi; otherwise install it in PortMaster under
  Options → Runtime Manager.
- **A Mac or a Linux PC** (on Windows, use WSL) with `curl`, `ar`, `tar`, `gzip`,
  `python3` and `ffmpeg`. On a Mac: `xcode-select --install` and `brew install ffmpeg`.
- **Your copy of the game:** the folder that contains `www/`. On Steam: right-click the
  game → Manage → Browse local files.
- **Space:** about 2 GB free on the PC while building, 1.1 GB on the card.

## Build

Download this repository (Code → Download ZIP, then unzip) or clone it. In a terminal,
in the repository's folder:

```sh
bash prepare_fh_arkos.sh "/path/to/Fear & Hunger"
```

The script:

1. Copies the port's files from this repository.
2. Downloads NW.js 0.117.0 (about 120 MB) and the libraries it needs from Debian 12.
   Each download is checked against its published checksum.
3. Copies your `www/` and decrypts the images and audio.
4. Converts the music to mono, which saves a lot of memory.

The result is in `ports_out/`. Your game folder is not changed.

## Install

If the game is already on the card, copy `fearandhunger/www/save` to your computer first
and put it back at the end: a Mac's Finder deletes the old folder when you choose
"Replace".

1. Copy `ports_out/Fear & Hunger.sh` and the folder `ports_out/fearandhunger/` into the
   `ports` folder where your games are: `roms/ports`, or `roms2/ports` if the games are on
   a second card. On a PC, the games card shows up as `EASYROMS`.
2. Restart EmulationStation (Start → Quit → Restart EmulationStation) so that Ports
   lists the game.
3. Start Fear & Hunger from Ports.

Saves are in `fearandhunger/www/save` and work with the PC version in both directions.
As in the game, you save at beds.

The save before the last one in each slot is kept next to it, as `file1.rpgsave.bak` and so
on, and the port uses it by itself if the save is missing or damaged. To go back to it
yourself, delete `file1.rpgsave` and take `.bak` off the other's name. To delete a save for
good, delete both.

### Updating

For a newer version of this repository you don't need to build again.

> [!WARNING]
> Do not copy the `fearandhunger` folder itself over the one on the card. On a Mac,
> "Replace" in Finder deletes the old folder first, with the game and your saves in it.
> Copy what is **inside** it, as below.

1. Copy the card's `fearandhunger/www/save` folder to your computer, to be safe.
2. Copy `Fear & Hunger.sh` from the repository into `ports`, over the old one.
3. Open the repository's `fearandhunger` folder (not the one in `ports_out`), select
   everything in it, and copy that into the card's `fearandhunger` folder. Replace the
   files it asks about.

Or in a terminal, in the repository's folder (`/Volumes/EASYROMS` is the card on a Mac):

```sh
cp "Fear & Hunger.sh" /Volumes/EASYROMS/ports/
cp -R fearandhunger/. /Volumes/EASYROMS/ports/fearandhunger/
```

Those are only the port's small files, so NW.js, the libraries, the game and your saves
stay as they are. `settings.txt` is replaced too, so note any changes you made to it first.

## Controls

| Button | Does |
|---|---|
| D-pad, left stick | Move, choose |
| A | Confirm, talk, interact |
| B | Cancel, open the menu |
| X | Light a torch. At a coin toss: take the highlighted side and spend a lucky coin on it. On the name entry screen: delete a letter |
| Y, L2 | Shift: hold to dash; also shoots the bow and backstabs, as the game's texts explain |
| R2 | Phase step (the C key), once you have the skill |
| L1 / R1 | Page up / down in long lists, previous / next party member. Hold R1 to skip through messages |
| Start, Select | Open the menu |
| Select + Start | Quit |

X buzzes if you have no torch or no lucky coin. Holding L2 (or Y) while you confirm with A
spends the lucky coin too, as Shift does on a PC. Item and skill texts name the button
instead of the key: `[L2]` for `[SHIFT]`, `[R2]` for `[C]`.

The mapping is in `fearandhunger/fearandhunger.gptk`; what X and R2 do is in `patch.js`, section 8.

## What the port changes

Nothing in your game files is edited. `patch.js` changes the engine as it runs. Every
change has a switch in `fearandhunger/settings.txt` that puts the game's own behaviour
back. The file has one `KEY=VALUE` per line, and it explains each one.

| Change | Switch back |
|---|---|
| Events far off the screen skip their logic and their sprites | `FNH_CULL=0` |
| Event pages are refreshed at most every 250 ms (an event about to start is always up to date) | `FNH_REFRESH_MS=0` |
| Event scripts whose run would change nothing are skipped | `FNH_EVENT_OPT=0` |
| The light mask is drawn only for frames that are shown; the lighting plugin's text parsing is cached | `FNH_LIGHT_OPT=0` |
| Events that stand still, sprites outside the view and sprites on a step that is not drawn are not updated: about 12–20% less work per picture on the busy maps | `FNH_REST_OPT=0` |
| Menus and the title are drawn 30 times a second instead of 60. The game still reacts 60 times a second; the graphics chip's load halves and the handheld stays cooler | `FNH_MENU_FPS=0` |
| All lights drawn in one pass by the graphics chip, at half resolution (at most 5 of 255 different), instead of one by one on a canvas that is then copied | `FNH_LIGHT_GL=0`, `FNH_LIGHT_SCALE=1` |
| Window backgrounds are painted once and shared | `FNH_WINDOW_OPT=0` |
| The tilemap uses 2 textures instead of 4; the last scene's textures are released when a new scene starts | `FNH_MEM_OPT=0` |
| Unused textures are dropped after 120 frames instead of 600 | `FNH_TEXTURE_GC=600` |
| Faster save compression and backup: a save stops the game for a bit over a second. The files are the same as the game's own | `FNH_FAST_SAVE=0` |
| A save is written to a new file, and takes the old one's place only once it is on the card. The save before it stays as a backup. Before, switching the handheld off within half a minute of saving could lose the save, and so could a full card | `FNH_SAFE_SAVE=0` |
| Saving and loading no longer slow the game down. The game's own save code left it running at half speed after every save and load. Save files stay byte-for-byte the same | `FNH_SAVE_OBJECTS=0` |
| Frames in which no game step ran are not drawn | `FNH_RENDER_IDLE=1` |
| At most 2 game steps per drawn frame, so below 30 fps the game slows down slightly instead of jumping | `FNH_MAX_STEPS=0` |
| Screen effects of the later areas (blurred corners, stronger colours, split colours) drawn in one pass instead of three, and left out on the maps that would drop below 30 fps with them; god rays off, they alone take over 200 ms a frame | `FNH_FILTERS=2` (on every map), `FNH_FILTERS=99` (god rays too), `FNH_FILTERS=0` (none) |
| Passes over the whole screen that change nothing are left out (the tint filter without a tint, the window layer without a window, whatever a fight's background hides), and the light mask is redrawn only when a light has changed and left out where it is white all over. Shaders use full precision, which removes thin wrong lines between tiles | `FNH_GPU_OPT=0` |
| Fog as in the original game, up to three layers | `FNH_FOG=0` (none), `FNH_FOG=1` (one layer) |
| Audio decoded at 22 kHz | `FNH_AUDIO_HZ=0` |
| The image cache holds 24 megapixels instead of 10, so coming back from a fight reloads nothing from the card | `FNH_CACHE_MP=10` |
| Big pictures (fight sheets, tilesets, backgrounds) are decoded on background threads while a scene is set up | `FNH_DECODE=0` |
| Text widths and window colours are worked out once; empty enemy target windows in fights are cleared once, not every frame | `FNH_TEXT_OPT=0` |
| Letters and labels are drawn once and copied from then on; the item menu wrote its descriptions letter by letter | `FNH_TEXT_COPIES=0` |
| Sound effects are decoded once and kept in memory (up to 16 MB), instead of read from the card on every footstep | `FNH_SE_CACHE=0` |
| Music and ambience are decoded a few seconds ahead instead of whole; a track took up to 25 MB and was decoded again after every fight. The samples are the same, every one | `FNH_MUSIC_STREAM=0` |
| The map screen is kept while a menu or a fight is up instead of rebuilt, picture sprites are made when a picture is shown, and the picture behind a menu is copied straight from the screen | `FNH_KEEP_MAP=0` |
| X and R2 have the torch, lucky coin and phase step; a quick tap during a slow frame is no longer lost | `FNH_BUTTONS=0` |
| Fixes a crash in the game itself: if an enemy's script made it act just after the whole party had died (the yellow mage's ritual, for one), the game stopped with "Cannot read properties of null (reading 'scope')". Now it goes on to the game over | `FNH_CRASH_FIX=0` |

Also in `settings.txt`, off by default: `FNH_SKIP_VIDEO=1` skips the 33-second intro
video, and `FNH_AUDIO_LATENCY=playback` uses a larger audio buffer if the sound crackles.

Outside `patch.js`:

- **`package.json`**: the JavaScript engine compiles the game's busiest code sooner, sets
  memory limits, and turns off Chromium's background services. It also gives the engine no
  network (a proxy that does not exist): Chromium downloaded AI model files over Wi-Fi
  during play and unpacked them about a minute in. The game itself never goes online.
- **`gl_args.txt`**: draws through OpenGL ES, synced to the screen.
- **The launcher, `Fear & Hunger.sh`**, does the following while the game runs; all of
  it is undone at exit:
  - Reads the engine into memory while it sets up. Otherwise its code came off the card
    in small pieces during play, and the game froze for 1 to 3 seconds at a time in the
    first minute after the handheld was switched on. `engine.py` also locks the 61 MB
    that stay in use (listed in `engine-pages.txt`), because the system dropped them
    and read them again about a minute in. The list fits only this NW.js version; with
    another one, the engine is read but not locked.
  - Has glibc give freed memory back (`MALLOC_ARENA_MAX`, `MALLOC_MMAP_THRESHOLD_`,
    `MALLOC_TRIM_THRESHOLD_`). Left alone it kept 100 MB and more of holes.
  - Adds 1 GB of compressed swap in RAM (zram).
  - Sets the CPU, GPU and memory clocks to performance.
  - Runs the game at a higher priority.
  - Stops Chromium's unused AI model service, which would otherwise hold 70 MB.

## Logs and problems

Each session writes three logs in `fearandhunger/`:

- `log.txt`: the launcher and the engine.
- `log-game.txt`: frame timings every 10 s.
- `log-sys.txt`: temperature, clocks and memory every 2 s.

The next start moves them to `fearandhunger/oldlogs/1`. The three sessions before the
current one are kept, 1 is the newest.

The last two are for measuring. To turn them off, delete the line `FNH_FRAMEPROF=1` from
`settings.txt` and add `FNH_SYSMON=0`. If you report a problem, attach all three.

| You see | What to do |
|---|---|
| Black screen, then back to Ports | Read the end of `log.txt`; it says why |
| "Westonpack runtime missing" | PortMaster → Options → Runtime Manager → `weston_pkg_0.2` |
| "Game files missing" | `www/` is not in `ports/fearandhunger/` |
| "NW.js missing" or "glibc missing" | The build did not finish: run the script again, then copy again |
| "Missing libraries: …" | Please report the list |
| Back to Ports at once, and `log.txt` has no Chromium lines after "starting weston" | A file in `nwjs/` was damaged on the card. This happened once in testing, after the card was removed without ejecting. Copy `nwjs/` from `ports_out` again |

## Known issues

- The first map after the handheld is switched on can still pause for a second or two
  while its files are read from the card.
- The handheld heats up to 80–85 °C and slows its CPU down after a few minutes of play.
- In long sessions (45 minutes or more), memory fills up and the game can start to
  stutter. Quitting and starting again fixes it.
- The first seconds after loading a save are slower, while the JavaScript engine warms
  up.
- `FNH_RENDER_SCALE` below 1 cuts off part of the name entry window.

## Credits and licence

- Fear & Hunger by Miro Haverinen.
- The original port: [FearAndHunger-PortMaster](https://github.com/omka-1337/FearAndHunger-PortMaster)
  by omka-1337. Its copyright notice is kept in `LICENSE`.
- NW.js, PortMaster (its Weston runtime and gptokeyb) and Debian.

The port's own files are MIT, see `LICENSE`. The licences of everything the build
downloads are in `fearandhunger/licenses/README.txt`.

Like the original port, this port's code was written with an AI assistant (Claude)
and tested on a real R36S.
