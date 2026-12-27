//=============================================================================
// patch.js - port compatibility and memory layer for Fear & Hunger
//-----------------------------------------------------------------------------
// NW.js runs this before any script of the game, through "inject_js_start" in
// package.json. Nothing here edits the player's own files: the www/ folder they
// copy in is read exactly as it came off their install.
//
// Five jobs, in order of how much they matter:
//
//   1. Stub greenworks, without which the game dies before the title screen.
//   2. Keep the decoded audio small enough to fit a 1 GB handheld.
//   3. Render into a buffer the size of the panel instead of 816x624.
//   4. Survive, loudly, when the GPU context goes away.
//   5. Spend the frame on what the player can actually see.
//
// Every knob can be overridden from the launcher with an environment variable,
// which is how a tester narrows down a problem without editing this file.
//=============================================================================

(function () {
    'use strict';

    var GAME_WIDTH  = 816;
    var GAME_HEIGHT = 624;

    var CFG = {
        // Fraction of 816x624 to render into. Native by default. Scaling down used to
        // be the biggest frame rate knob here, but that was while the game's fullscreen
        // shader filters were still running; with those off it buys nothing measurable
        // on a Mali-G31 - 17-24 fps in a 328 event dungeon either way - and it costs a
        // quarter of the name entry window, which comes out clipped at any scale below
        // 1 for reasons three investigations have failed to pin down. Sharp and whole
        // beats fast and broken when the two are the same speed.
        renderScale: parseFloat(process.env.FNH_RENDER_SCALE || '1'),
        // Decoded audio costs duration x rate x channels x 4 bytes. 0 leaves it alone.
        audioHz:     parseInt(process.env.FNH_AUDIO_HZ || '22050', 10),
        // ImageCache limit in megapixels. The game ships 10 (40 MB of RGBA). Cutting
        // this to save memory backfires: every eviction is a fresh read from the SD
        // card, and the card is far more expensive than the RAM saved. 24 holds a
        // fight's party sheets (2074x1382 each) and the map's tilesets at once, so the
        // way back from a fight reads nothing again: five fights on map 31 loaded 41
        // files instead of 62, for about 35 MB more at the low point.
        cacheMp:     parseFloat(process.env.FNH_CACHE_MP || '24'),
        // The intro is 33s of 816x624 VP9, decoded in software on these devices.
        skipVideo:   process.env.FNH_SKIP_VIDEO === '1',
        // Reload at the title screen if the GPU context dies, instead of drawing garbage.
        reloadOnContextLoss: process.env.FNH_NO_GL_RELOAD !== '1',
        // PIXI drops any texture unused for this many drawn frames, checking as often.
        // rpg_core.js sets it to 1, which means every window, menu and message box is
        // thrown off the GPU the moment it stops being drawn and uploaded again the
        // next time it appears. 600 kept a fight's 50 MB of textures for up to 40 s
        // after it, and on this board GPU memory is the same 1 GB as everything else:
        // the handheld swapped. 120 is about 4 s.
        textureGcIdle: parseInt(process.env.FNH_TEXTURE_GC || '120', 10),
        // The tilemap reserves four 2048x2048 textures (64 MB); MV's nine tileset
        // images fit in three. FNH_MEM_OPT=0 keeps the fourth.
        memOpt:      process.env.FNH_MEM_OPT !== '0',
        verbose:     process.env.FNH_VERBOSE === '1',
        // Counts and times the three things MV spends its time on when a window opens.
        profile:     process.env.FNH_PROFILE === '1',
        // Logic steps the fixed timestep may run per rendered frame. The game ships
        // TDDP_FluidTimestep, which replaces SceneManager.updateMain with a 1/60
        // accumulator drained in a while loop. The moment a frame costs more than
        // 16.6 ms that loop runs the whole of the map logic twice, which makes the
        // frame longer again, which asks for a third step. It is a cliff with a 0.25 s
        // floor, so up to 15 logic steps can land in one pass, and it is the best
        // explanation anyone has for both the dungeon frame rate and the stalls when
        // a window opens. 1 means never catch up, and on hardware that renders at
        // 20 fps that is the game running at a third of its proper speed - smooth and
        // wrong. 2 was the setting that felt right on an RG40XX V: the logic lands at
        // 20-50 Hz while walking a dungeon, close enough to real time, and the cliff
        // still cannot build because two is the ceiling. 0 leaves the plugin's own
        // loop alone, cliff included.
        maxSteps:    parseInt(process.env.FNH_MAX_STEPS || '2', 10),
        // 0 updates everything. 1 skips the logic of events that are off screen and
        // have no reason to run, which is where almost all of the saving is and which
        // nothing can see. 2 also skips their sprites - cheaper again, but a sprite
        // that has not updated has not loaded its bitmap either, so a character walked
        // towards appears late and at arm's length. That is why 2 is not the default.
        cull:        parseInt(process.env.FNH_CULL || '1', 10),
        // Smallest gap in ms between two full page condition refreshes. Hunger and
        // sanity tick constantly here, and every tick re-evaluates the pages of every
        // event on the map. 0 refreshes as shipped.
        refreshMs:   parseInt(process.env.FNH_REFRESH_MS || '50', 10),
        // How many of a map's fog layers to draw. 46 of the 169 maps carry three
        // <fog effect> blocks, and each one is a fullscreen TilingSprite with additive
        // blending - three more screens of blended fill on top of the tilemap and the
        // characters. A high number keeps the game as the author built it.
        fogLayers:   parseInt(process.env.FNH_FOG || '99', 10),
        // Fullscreen shader passes the game asks FilterController for. Map 124 alone
        // creates two zoomblurs and an rgbsplit over the whole screen, and a zoom blur
        // samples the frame dozens of times per pixel. None of it shows up in a CPU
        // profile - the timers here measure the call that queues the work, not the GPU
        // doing it - which is why 35 ms of a 37 ms frame had no owner. Off by default:
        // on the map where a witch drags you under, two zoomblurs and an rgbsplit cost
        // 14 fps against 21 without them, and that map is one of 37 using zoomblur.
        // That was before installFewerPasses. 1 draws them all but the god rays, which
        // alone take over 200 ms a picture, and leaves them out on the maps that would
        // drop below 30 fps; 2 draws them on those maps too. FNH_FILTERS=99 puts the
        // game's own look back.
        filters:     parseInt(process.env.FNH_FILTERS || '0', 10),
        // Saving: the slot backup as a file copy and a faster LZString compressor, both
        // byte for byte the same output as MV's. 0 puts MV's own code back.
        fastSave:    process.env.FNH_FAST_SAVE !== '0',
        // Saves that survive the power going off, and a backup that stays: see
        // installSafeSave. 0 writes save files the way MV does.
        safeSave:    process.env.FNH_SAFE_SAVE !== '0',
        // Saving and loading that leave the game's objects as V8 laid them out; MV's
        // own leaves them slow to read after every save and load (installFastJsonEx).
        // Same save files. 0 puts MV's own back.
        saveObjects: process.env.FNH_SAVE_OBJECTS !== '0',
        // Big pictures decoded on Chromium's worker threads while a scene is built,
        // instead of on the game's thread at their first draw (section 4f). The same
        // textures. 0 decodes them the usual way.
        decode:      process.env.FNH_DECODE !== '0',
        // The map's sprites kept while a menu or a fight is up, picture sprites made when
        // a picture is shown, the menu's background copied straight (section 4g).
        keepMap:     process.env.FNH_KEEP_MAP !== '0',
        // Text widths and window colours worked out once, and blank enemy select
        // windows cleared once rather than every frame (section 7). Same pixels.
        textOpt:     process.env.FNH_TEXT_OPT !== '0',
        // Letters and short labels drawn once and copied after that (section 7a). Same
        // pixels. 0 draws each one anew.
        textCopies:  process.env.FNH_TEXT_COPIES !== '0',
        // Sound effects decoded once and kept in memory (section 7b). Same sound,
        // without the file read and decode before each play.
        seCache:     process.env.FNH_SE_CACHE !== '0',
        // Music and ambience decoded a few seconds ahead instead of whole (section 7c).
        musicStream: process.env.FNH_MUSIC_STREAM !== '0',
        // The game's extra keys on the handheld's buttons (section 8). 0 leaves X as the
        // name entry screen's delete key only, and R2 without a use.
        buttons:     process.env.FNH_BUTTONS !== '0',
        // TerraxLighting work that changes nothing on screen (section 6). 0 leaves the
        // plugin exactly as shipped.
        eventOpt:    process.env.FNH_EVENT_OPT !== '0',
        // Map steps: no work for events that stand still and for sprites that are not
        // drawn this step or are outside the view. See 5b and 5c.
        restOpt:     process.env.FNH_REST_OPT !== '0',
        // Pictures a second in menus and on the title. The game still runs 60 steps a
        // second there. 0 draws after every step.
        menuFps:     parseInt(process.env.FNH_MENU_FPS || '30', 10),
        // Passes over the whole screen that change nothing in the picture are left out:
        // see installFewerPasses. 0 draws them all.
        gpuOpt:      process.env.FNH_GPU_OPT !== '0',
        // A crash of the game's own, when a fight's script makes an enemy act after the
        // whole party has died: see installForcedActionFix. 0 leaves it in.
        crashFix:    process.env.FNH_CRASH_FIX !== '0',
        windowOpt:   process.env.FNH_WINDOW_OPT !== '0',
        lightOpt:    process.env.FNH_LIGHT_OPT !== '0',
        // Resolution of the light mask as a fraction of the screen. The mask is soft
        // gradients, so 0.5 (a quarter of the pixels) is at most 2 of 255 off; hard edged
        // tile lights would blur. 1 is the plugin's own resolution.
        lightScale:  parseFloat(process.env.FNH_LIGHT_SCALE || '0.5'),
        // Lights drawn in one pass by the graphics chip instead of on a canvas.
        lightGl:     process.env.FNH_LIGHT_GL !== '0',
        // AudioContext latencyHint: interactive, balanced, playback or seconds. Empty
        // keeps Chromium's default, the smallest buffer. Larger means fewer underruns
        // when the CPU is pegged, and sound effects that land a little later.
        audioLatency: process.env.FNH_AUDIO_LATENCY || '',
        // 1 renders frames in which no logic step ran, as before. Those frames repeat
        // the one before them; see 5a.
        renderIdle:  process.env.FNH_RENDER_IDLE === '1'
    };

    // Counters the frame profiler reads, kept by the sections that do the work.
    var perf = {
        steps: 0, frames: 0, culledEv: 0, seenEv: 0, culledSpr: 0, refreshSkipped: 0,
        keep: null, lightMs: 0, lightSkipped: 0, lightSame: 0, lightWrites: 0, staleStarts: 0, scriptsSkipped: 0
    };

    // False during a logic step whose result the player will never see, because
    // another step runs before the frame is drawn. Set by 5a, read by section 6.
    var drawThisStep = true;

    var fs = null, logPath = null, reloaded = false;
    try {
        fs = require('fs');
        logPath = require('path').join(process.cwd(), 'log-game.txt');
        // A reload after a lost GPU context runs this file again. Keep what the log
        // already says about why, rather than starting it over.
        try {
            reloaded = sessionStorage.getItem('fnhLogStarted') === '1';
            sessionStorage.setItem('fnhLogStarted', '1');
        } catch (e) {}
        if (!reloaded) fs.writeFileSync(logPath, '');
    } catch (e) { /* logging is a nicety, never a reason to fail */ }

    // Lines reach the card in order, one write at a time, off the main thread. A
    // synchronous append per line put an SD card write inside every slow frame the
    // profiler reported - the one place it must not be.
    var logQueue = [], logBusy = false;
    function flushLog() {
        if (logBusy || !logQueue.length) return;
        logBusy = true;
        var chunk = logQueue.join('');
        logQueue.length = 0;
        fs.appendFile(logPath, chunk, function () { logBusy = false; flushLog(); });
    }

    function log(msg) {
        var line = '[' + (performance.now() / 1000).toFixed(1) + 's] ' + msg;
        try { console.log(line); } catch (e) {}
        if (fs && logPath) {
            logQueue.push(line + '\n');
            try { flushLog(); } catch (e) { logBusy = false; }
        }
    }
    // A reload or the window closing must not take the last lines with it.
    try {
        window.addEventListener('beforeunload', function () {
            if (!fs || !logPath || !logQueue.length) return;
            try { fs.appendFileSync(logPath, logQueue.join('')); } catch (e) {}
            logQueue.length = 0;
        });
    } catch (e) {}
    if (reloaded) log('--- page reloaded ---');

    //-------------------------------------------------------------------------
    // 0. TerraxLighting's text work
    //
    // On every step the light plugin splits and lowercases the note of every event on
    // the map (350 on the first dungeon map), lowercases the whole map note once per
    // light and searches it, and tests each light's color with a regular expression.
    // All of it depends only on text that never changes, so the plugin's file gets
    // these few expressions swapped for lookups that remember their answers, as it
    // loads. If the file isn't exactly the one this was written for, it loads as is.
    // Part of FNH_LIGHT_OPT.
    //-------------------------------------------------------------------------
    function fnhLightText() {
        var lowered = new Map(), words = new Map(), colors = new Map(), found = new Map();
        var COLOR = /(^#[0-9A-F]{6}$)|(^#[0-9A-F]{3}$)/i;
        return {
            lower: function (s) {
                if (typeof s !== 'string') return s.toLowerCase();     // throws as before
                var r = lowered.get(s);
                if (r === undefined) lowered.set(s, r = s.toLowerCase());
                return r;
            },
            split: function (s) {                       // a fresh array: the plugin shifts it
                if (typeof s !== 'string') return s.split(' ');
                var r = words.get(s);
                if (r === undefined) words.set(s, r = s.split(' '));
                return r.slice();
            },
            color: function (s) {
                var r = colors.get(s);
                if (r === undefined) colors.set(s, r = COLOR.test(s));
                return r;
            },
            find: function (s, what) {
                if (typeof s !== 'string' || what !== 'daynight') return s.search(what);
                var r = found.get(s);
                if (r === undefined) found.set(s, r = s.search(what));
                return r;
            }
        };
    }
    // The swaps, each with how often the file has it. Anything else: null.
    function fnhTerraxText(src) {
        var swaps = [
            ['note.split(" ")', '__fnhLight.split(note)', 4],
            ['note_args.shift().toLowerCase()', '__fnhLight.lower(note_args.shift())', 4],
            ['/(^#[0-9A-F]{6}$)|(^#[0-9A-F]{3}$)/i.test(colorvalue)', '__fnhLight.color(colorvalue)', 1],
            ['$dataMap.note.toLowerCase()', '__fnhLight.lower($dataMap.note)', 2],
            ['mapnote.search("daynight")', '__fnhLight.find(mapnote, "daynight")', 1]
        ];
        if (src.indexOf('__fnhLight') >= 0) return null;
        for (var i = 0; i < swaps.length; i++) {
            if (src.split(swaps[i][0]).length - 1 !== swaps[i][2]) return null;
        }
        swaps.forEach(function (w) { src = src.split(w[0]).join(w[1]); });
        return src;
    }
    if (CFG.lightOpt && typeof Node !== 'undefined' && typeof Blob !== 'undefined') {
        window.__fnhLight = fnhLightText();
        var _appendChild = Node.prototype.appendChild;
        Node.prototype.appendChild = function (node) {
            if (node && node.tagName === 'SCRIPT' && !node.__fnh && /\/plugins\/TerraxLighting\.js$/.test(node.src || '')) {
                node.__fnh = true;
                try {
                    // Synchronous, so the file stays in its place in the plugin order.
                    var x = new XMLHttpRequest();
                    x.open('GET', node.src, false);
                    x.overrideMimeType('text/plain');
                    x.send();
                    var text = (x.status === 200 || x.status === 0) && fnhTerraxText(x.responseText);
                    if (text) {
                        var url = node.src;
                        node.src = URL.createObjectURL(new Blob([text + '\n//# sourceURL=' + url], { type: 'text/javascript' }));
                        log('light plugin: notes and colors read once');
                    } else {
                        log('light plugin: not the version this was written for, loaded as is');
                    }
                } catch (e) { log('light plugin left as is: ' + e); }
            }
            return _appendChild.apply(this, arguments);
        };
    }

    log('patch.js  nw=' + process.versions.nw + '  chromium=' + process.versions.chromium +
        '  arch=' + process.arch + '  cfg=' + JSON.stringify(CFG));

    //-------------------------------------------------------------------------
    // 1. greenworks
    //
    // js/plugins/Archeia_Steamworks.js is enabled and requires js/libs/greenworks
    // at the top level of the file. That module only ships .node binaries for
    // win32, win64 and macOS, so on aarch64 it resolves to undefined and the next
    // property assignment inside it throws - before the title screen, every time.
    //
    // Handing the plugin an inert object is enough. initAPI() returns undefined,
    // so SceneManager.steamworksInitialized() is false and every SteamManager
    // call short circuits for the rest of the run. The 205 achievement triggers
    // in the game's event data are plugin commands, and MV ignores plugin
    // commands it does not recognise, so nothing else notices. Achievements are
    // the only casualty, and there is no Steam client here to receive them.
    //-------------------------------------------------------------------------
    var steamStub = new Proxy({}, {
        get: function (target, prop) {
            if (prop in target) return target[prop];
            return function () { return undefined; };
        }
    });

    var realRequire = window.require;
    if (typeof realRequire === 'function') {
        window.require = function (id) {
            if (typeof id === 'string' && id.indexOf('greenworks') !== -1) {
                log('greenworks stubbed (' + id + ')');
                return steamStub;
            }
            return realRequire.apply(this, arguments);
        };
    } else {
        log('WARNING: no require() at inject time, the Steamworks plugin will throw');
    }

    //-------------------------------------------------------------------------
    // Failures go to the log rather than to a console nobody is watching.
    //-------------------------------------------------------------------------
    window.addEventListener('error', function (e) {
        // physical_attack_animation.js throws a SyntaxError here on every platform,
        // Windows included: it asks PluginManager for parameters under a name it is
        // not registered with, gets {}, and evals "[object Object]". Upstream bug,
        // harmless, and not worth alarming a tester over.
        // The error is reported against index.html, so the plugin's name only shows
        // up in the stack.
        var where = (e.filename || '') + ' ' + ((e.error && e.error.stack) || '');
        var benign = where.indexOf('physical_attack_animation') !== -1;
        log((benign ? 'known upstream error: ' : 'JS ERROR: ') + (e.message || '?') +
            ' @ ' + (e.filename || '?') + ':' + (e.lineno || 0));
    });
    window.addEventListener('unhandledrejection', function (e) {
        log('unhandled rejection: ' + e.reason);
    });

    document.addEventListener('DOMContentLoaded', function () {
        if (typeof Graphics === 'undefined' || typeof WebAudio === 'undefined') {
            log('FATAL: engine globals are missing, is www/ really an MV game?');
            return;
        }
        log('engine ' + Utils.RPGMAKER_VERSION + ', webgl=' + Graphics.hasWebGL());

        //---------------------------------------------------------------------
        // 2. Audio memory
        //
        // MV decodes every track to a float32 PCM buffer and holds BGM, BGS and
        // ME at once; shouldUseHtml5Audio() is hardcoded false in 1.6.0, so there
        // is no streaming path to fall back on. The game's longest ambience track
        // is 299 seconds of 48 kHz stereo, which is 109 MB on its own.
        //
        // Chromium decodes to the AudioContext's sample rate, so asking for a
        // lower one shrinks every buffer without touching a single file. Measured
        // on the three longest tracks at once: 292 MB of PCM as shipped, 67 MB
        // with this plus the mono re-encode tools/optimize_audio.py does (run by
        // hand on a PC; the launcher does not run it). Neither half does the job
        // alone - the rate here, the channel count there.
        //---------------------------------------------------------------------
        if (CFG.audioHz || CFG.audioLatency) {
            WebAudio._createContext = function () {
                var opts = {};
                if (CFG.audioHz) opts.sampleRate = CFG.audioHz;
                if (CFG.audioLatency) {
                    opts.latencyHint = isNaN(Number(CFG.audioLatency)) ? CFG.audioLatency : Number(CFG.audioLatency);
                }
                try {
                    this._context = new AudioContext(opts);
                } catch (e) {
                    log('AudioContext(' + JSON.stringify(opts) + ') refused: ' + e + ', using the default');
                    try { this._context = new AudioContext(); } catch (e2) { this._context = null; }
                }
                var c = this._context;
                log('AudioContext at ' + (c ? c.sampleRate : 'none') + ' Hz' +
                    (c && c.baseLatency !== undefined ? ', base latency ' + (c.baseLatency * 1000).toFixed(0) + ' ms' : ''));
            };
        }

        // The 22050 Hz context only pays off with mono music (tools/optimize_audio.py).
        // A fresh www/ copied straight from a PC still has stereo tracks, and those were
        // measured at a 988 MB peak - more than the device has. The launcher cannot
        // tell, so the first stereo track to load says so here.
        if (typeof WebAudio !== 'undefined' && WebAudio.prototype && WebAudio.prototype._onLoad) {
            var _audioOnLoad = WebAudio.prototype._onLoad, stereoWarned = false;
            WebAudio.prototype._onLoad = function () {
                if (!stereoWarned && this._buffer && this._buffer.numberOfChannels > 1 &&
                        /\/audio\/(bgm|bgs|me)\//.test(this._url || '')) {
                    stereoWarned = true;
                    log('WARNING: ' + this._url + ' is stereo. Run tools/optimize_audio.py on www/audio, ' +
                        'or long tracks can run the device out of memory.');
                }
                return _audioOnLoad.apply(this, arguments);
            };
        }

        //---------------------------------------------------------------------
        // 3. Render resolution
        //
        // The game is 816x624 and the panel is smaller, so MV is already shrinking
        // the frame on its way to the screen. Rendering straight into a buffer the
        // size of the panel removes that waste: on 640x480 it is 40% fewer pixels
        // for a frame that is, pixel for pixel, the one the player was seeing.
        //
        // _centerElement has to come along, because it sizes the CSS box from
        // element.width, which is no longer the logical width.
        //---------------------------------------------------------------------
        var scale = CFG.renderScale;
        if (!scale) {
            scale = Math.min(window.innerWidth / GAME_WIDTH, window.innerHeight / GAME_HEIGHT);
        }
        scale = Math.max(0.5, Math.min(1, scale));

        if (Math.abs(scale - 1) > 0.01) {
            Graphics._createRenderer = function () {
                PIXI.dontSayHello = true;
                var options = { view: this._canvas, resolution: scale, autoResize: false };
                try {
                    switch (this._rendererType) {
                    case 'canvas':
                        // Kept for completeness. The software renderer core dumps on this
                        // game, so a device that cannot give us WebGL cannot run the port.
                        this._renderer = new PIXI.CanvasRenderer(this._width, this._height, options);
                        break;
                    case 'webgl':
                        this._renderer = new PIXI.WebGLRenderer(this._width, this._height, options);
                        break;
                    default:
                        this._renderer = PIXI.autoDetectRenderer(this._width, this._height, options);
                        break;
                    }
                    if (this._renderer && this._renderer.textureGC) {
                        this._renderer.textureGC.maxIdle = CFG.textureGcIdle;
                    }
                } catch (e) {
                    this._renderer = null;
                    log('renderer creation failed: ' + e);
                }
            };
            Graphics._updateCanvas = function () {
                this._canvas.width = Math.round(this._width * scale);
                this._canvas.height = Math.round(this._height * scale);
                this._canvas.style.zIndex = 1;
                this._centerElement(this._canvas);
            };
            Graphics._centerElement = function (element) {
                element.style.position = 'absolute';
                element.style.margin = 'auto';
                element.style.top = 0;
                element.style.left = 0;
                element.style.right = 0;
                element.style.bottom = 0;
                element.style.width = (this._width * this._realScale) + 'px';
                element.style.height = (this._height * this._realScale) + 'px';
            };
            log('rendering at ' + Math.round(GAME_WIDTH * scale) + 'x' + Math.round(GAME_HEIGHT * scale) +
                ' for a ' + window.innerWidth + 'x' + window.innerHeight + ' screen');
        } else {
            log('rendering at native 816x624');
        }

        // Even when the renderer is left at native scale, the GC setting still applies.
        // Graphics._renderer does not exist yet here: SceneManager.run creates it on
        // window load. So the setting has to ride on _createRenderer, or at native
        // scale rpg_core.js's maxIdle = 1 stays, and every 600 frames PIXI drops every
        // texture that was not drawn in the last one.
        if (CFG.textureGcIdle) {
            var _createRendererGc = Graphics._createRenderer;
            Graphics._createRenderer = function () {
                _createRendererGc.apply(this, arguments);
                if (this._renderer && this._renderer.textureGC) {
                    this._renderer.textureGC.maxIdle = CFG.textureGcIdle;
                    this._renderer.textureGC.checkCountMax = Math.max(60, Math.min(600, CFG.textureGcIdle));
                    log('texture GC maxIdle = ' + CFG.textureGcIdle + ' frames, checked every ' +
                        this._renderer.textureGC.checkCountMax);
                }
            };
        }

        // Where the time actually goes when a menu opens: drawing the text on the CPU,
        // pushing the result to the GPU, or rebuilding a window's nine background parts.
        if (CFG.profile) {
            var stats = { text: [0, 0], upload: [0, 0], parts: [0, 0] };
            function timed(obj, name, slot) {
                var orig = obj[name];
                if (!orig) return;
                obj[name] = function () {
                    var t0 = performance.now();
                    var r = orig.apply(this, arguments);
                    stats[slot][0]++;
                    stats[slot][1] += performance.now() - t0;
                    return r;
                };
            }
            timed(Bitmap.prototype, 'drawText', 'text');
            timed(Bitmap.prototype, 'checkDirty', 'upload');
            if (typeof Window !== 'undefined' && Window.prototype) {
                timed(Window.prototype, '_refreshAllParts', 'parts');
            }
            setInterval(function () {
                log('profile  drawText=' + stats.text[0] + ' calls/' + stats.text[1].toFixed(0) + 'ms' +
                    '  textureUpload=' + stats.upload[0] + '/' + stats.upload[1].toFixed(0) + 'ms' +
                    '  windowParts=' + stats.parts[0] + '/' + stats.parts[1].toFixed(0) + 'ms');
                stats = { text: [0, 0], upload: [0, 0], parts: [0, 0] };
            }, 10000);
            log('profiler on');
        }

        // FNH_FRAMEPROF=1 is installed from the window load handler: see
        // installFrameProfiler below for why it cannot go in here.

        if (CFG.skipVideo) {
            Graphics.playVideo = function () { log('video skipped'); };
        }

        // Saving blocks the main thread, and on a Cortex-A35 a save was logged as a
        // single 19 s frame. Before overwriting a slot, MV 1.6.0 backs it up by
        // decompressing the file and compressing it again with LZString - half of a
        // save's compression time, for a .bak that comes out byte for byte the same
        // as the file it started from (checked on a 2 MB save). Copying the file
        // gives that same .bak. Errors still throw into DataManager.saveGame's rescue.
        if (CFG.fastSave && fs && fs.copyFileSync && typeof StorageManager !== 'undefined' && StorageManager.backup) {
            var _backup = StorageManager.backup;
            StorageManager.backup = function (savefileId) {
                if (this.isLocalMode() && this.exists(savefileId)) {
                    var src = this.localFilePath(savefileId);
                    var t0 = performance.now();
                    fs.copyFileSync(src, src + '.bak');
                    log('save backup copied in ' + (performance.now() - t0).toFixed(0) + ' ms');
                    return;
                }
                return _backup.apply(this, arguments);
            };
        }

        // The rest of a save is LZString.compressToBase64 on ~2 MB of JSON: 0.46 s on a
        // desktop, so ~10 s here. The game's LZString 1.3.x builds every phrase as a new
        // string and hashes it, once per input character. The same LZW walk over numbers
        // in typed arrays emits the same bits many times faster, and the base64 step
        // is plain base64 of those 16-bit words, which Node does natively. Both were
        // checked byte for byte against the original on every save and 6,000 random
        // inputs, and are checked again here at boot against whatever LZString the game
        // shipped: any difference and the original stays.
        if (CFG.fastSave && typeof LZString !== 'undefined' && LZString.compress && LZString.compressToBase64) {
            installFastLZString();
        }

        if (CFG.safeSave && fs && typeof StorageManager !== 'undefined' && StorageManager.saveToLocalFile) {
            installSafeSave();
        }

        // A save, a load and the battle plugins' deep copies used to leave the
        // game's objects slow to read for the rest of the session (see
        // installFastJsonEx).
        if (CFG.saveObjects) installFastJsonEx();

        //---------------------------------------------------------------------
        // 4. GPU context loss
        //
        // PIXI 4.5.4 does not recover from a lost WebGL context: the game keeps
        // running and keeps drawing, but what reaches the screen is garbage, often
        // a vertically mirrored frame. On a handheld the context goes away when
        // the device sleeps. Reloading lands back at the title screen with saves
        // intact, which beats a game that looks broken and is not.
        //---------------------------------------------------------------------
        var canvas = document.getElementById('GameCanvas') || Graphics._canvas;
        if (canvas && canvas.addEventListener) {
            canvas.addEventListener('webglcontextlost', function (e) {
                e.preventDefault();
                log('WebGL context lost' + (CFG.reloadOnContextLoss ? ', reloading' : ''));
                if (CFG.reloadOnContextLoss) setTimeout(function () { location.reload(); }, 500);
            }, false);
            canvas.addEventListener('webglcontextrestored', function () {
                log('WebGL context restored');
            }, false);
        }

        //---------------------------------------------------------------------
        // 4b. Text alignment
        //
        // Bitmap.drawText sets context.textAlign = align, and most callers pass no
        // align: drawTextEx draws every character of a message that way, and some
        // plugin passes a line height (36) there. Chromium ignores the bad value but
        // builds a console warning with a stack trace for each call and sends it to
        // the browser process, which with --enable-logging writes it to log.txt -
        // thousands of lines a minute in battle menus (one session's log.txt).
        // An ignored value leaves textAlign at what drawText's context.save() kept,
        // so pass that value instead: same pixels, no warning. drawText only moves
        // the text for 'center' and 'right', so a context left at either of those
        // goes through unchanged. Installed here, before the plugins load, so their
        // drawText aliases still see the align they were given.
        //---------------------------------------------------------------------
        if (typeof Bitmap !== 'undefined' && Bitmap.prototype.drawText) {
            var _drawText = Bitmap.prototype.drawText;
            Bitmap.prototype.drawText = function (text, x, y, maxWidth, lineHeight, align) {
                var t = typeof align;
                if (text !== undefined && (t === 'undefined' || t === 'number' || t === 'boolean' ||
                        align === null || (t === 'string' && align !== 'left' && align !== 'center' &&
                        align !== 'right' && align !== 'start' && align !== 'end'))) {
                    var ctx = this._context;
                    var cur = ctx && ctx.textAlign;
                    if (cur && cur !== 'center' && cur !== 'right') {
                        return _drawText.call(this, text, x, y, maxWidth, lineHeight, cur);
                    }
                }
                return _drawText.apply(this, arguments);
            };
        }

        if (CFG.eventOpt) installEventWork();
        if (CFG.windowOpt) installWindowParts();
        if (CFG.memOpt) { installTilemapTextures(); installSceneCleanup(); }
        if (CFG.decode) installImageDecode();
        if (CFG.keepMap) installSceneReuse();

        if (CFG.verbose) {
            var frames = 0, worst = 0, last = performance.now(), lastReport = last;
            (function tick() {
                var now = performance.now(), dt = now - last;
                last = now; frames++;
                if (dt > worst) worst = dt;
                if (now - lastReport >= 10000) {
                    var m = performance.memory || {};
                    log('fps=' + (frames * 1000 / (now - lastReport)).toFixed(1) +
                        ' worst=' + worst.toFixed(0) + 'ms' +
                        ' heap=' + ((m.usedJSHeapSize || 0) / 1048576).toFixed(0) + 'MB' +
                        ' scene=' + (SceneManager._scene && SceneManager._scene.constructor.name));
                    frames = 0; worst = 0; lastReport = now;
                }
                requestAnimationFrame(tick);
            })();
        }
    });

    // FNH_WINTEST=1: a window with a known pattern, kept on screen across scene
    // changes. It goes through Scene_Base.addWindow so it lands in the scene's
    // _windowLayer, which is the thing that scissors window contents - adding it
    // straight to the scene skips that code and tests nothing.
    if (process.env.FNH_WINTEST === '1') {
        document.addEventListener('DOMContentLoaded', function () {
            var win = null, said = false;
            setInterval(function () {
                var scene = SceneManager._scene;
                if (!scene || !scene._windowLayer || !scene.addWindow) return;
                if (win && win.parent === scene._windowLayer) return;
                try {
                    win = new Window_Base(40, 40, 544, 320);
                    var c = win.contents;
                    c.fillRect(0, 0, c.width, c.height, '#004080');
                    c.fillRect(0, 0, c.width, 8, '#ff0000');
                    c.fillRect(0, c.height - 8, c.width, 8, '#00ff00');
                    c.fillRect(0, 0, 8, c.height, '#ffff00');
                    c.fillRect(c.width - 8, 0, 8, c.height, '#ff00ff');
                    c.fillRect(Math.floor(c.width / 2) - 4, 0, 8, c.height, '#ffffff');
                    win.drawText('TOP LEFT', 16, 0, 300, 36);
                    win.drawText('BOTTOM RIGHT', c.width - 260, c.height - 40, 250, 36, 'right');
                    scene.addWindow(win);
                    if (!said) {
                        log('wintest: window in the window layer, contents ' +
                            c.width + 'x' + c.height);
                        said = true;
                    }
                } catch (e) { log('wintest failed: ' + e); }
            }, 1500);
        });
    }

    window.addEventListener('load', function () {
        // Swallow FilterController's commands rather than unpicking its state: the
        // plugin keys everything by the id in the command, so a create that never
        // happened is a set that finds nothing and returns.
        if (CFG.filters < 1 && typeof Game_Interpreter !== 'undefined') {
            var FILTER_CMD = /^(createFilter|setFilter|moveFilter|moveFilterQ|eraseFilter|eraseFilterAfterMove|setFilterSpeed|enableFilter)$/i;
            var _pluginCommand = Game_Interpreter.prototype.pluginCommand;
            var dropped = 0;
            Game_Interpreter.prototype.pluginCommand = function (command, args) {
                if (FILTER_CMD.test(String(command))) {
                    if (++dropped === 1) log('fullscreen filters disabled');
                    return;
                }
                return _pluginCommand.apply(this, arguments);
            };
        }

        // PIXI leaves out a filter that is not enabled. On the class, so that it holds for
        // the filters a map's script makes anew and for ones that come with a save. On the
        // maps in SLOW_MAPS the R36S stays below 30 fps with the effects, walking, and on
        // those in SLOW_FIGHTS in fights.
        if (CFG.filters >= 1 && CFG.filters < 99 && typeof PIXI !== 'undefined' && PIXI.filters) {
            var SLOW_MAPS = [63, 80, 101, 124, 133, 134, 135, 136, 137, 138], SLOW_FIGHTS = [121];
            var switchable = function (name, on) {
                if (typeof PIXI.filters[name] !== 'function') return;
                Object.defineProperty(PIXI.filters[name].prototype, 'enabled', {
                    configurable: true,
                    get: function () { return on() && this._fnhEnabled !== false; },
                    set: function (value) { this._fnhEnabled = value; }
                });
            };
            var fastMap = function () {
                if (!$gameMap) return true;
                var id = $gameMap.mapId();
                return SLOW_MAPS.indexOf(id) < 0 && !($gameParty.inBattle() && SLOW_FIGHTS.indexOf(id) >= 0);
            };
            switchable('GodrayFilter', function () { return false; });
            if (CFG.filters < 2) ['ZoomBlurFilter', 'AdjustmentFilter', 'RGBSplitFilter'].forEach(function (name) { switchable(name, fastMap); });
            log('fullscreen filters: all but the god rays' + (CFG.filters < 2 ? ', none on ' + SLOW_MAPS.length + ' slow maps' : ''));
        }

        // Fog layers above the cap are built as usual and then left out of the render
        // pass. Hiding rather than skipping creation keeps VE_FogAndOverlay's own
        // bookkeeping intact: it compares a sprite's blend mode and z against the map
        // note every frame and rebuilds the fog if they disagree.
        if (CFG.fogLayers < 99 && typeof Spriteset_Map !== 'undefined' &&
                Spriteset_Map.prototype.createFog) {
            var _createFog = Spriteset_Map.prototype.createFog;
            Spriteset_Map.prototype.createFog = function (fogId) {
                var r = _createFog.apply(this, arguments);
                if (Number(fogId) > CFG.fogLayers && this._fogEffects && this._fogEffects[fogId]) {
                    this._fogEffects[fogId].visible = false;
                }
                return r;
            };
            log('fog layers limited to ' + CFG.fogLayers);
        }

        if (CFG.cacheMp && typeof ImageCache !== 'undefined') {
            // Community_Basic sets this from the game's own parameter when its plugin
            // loads, which happens before window load, so this lands after it.
            ImageCache.limit = CFG.cacheMp * 1000 * 1000;
            log('ImageCache.limit = ' + CFG.cacheMp + ' Mpx (' + (CFG.cacheMp * 4) + ' MB of RGBA)');
        }

        //---------------------------------------------------------------------
        // 5. Frame rate
        //
        // Everything here installs on window load rather than on DOMContentLoaded,
        // because PluginManager has run by then. That ordering is the whole point: a
        // wrapper installed last sits outermost, so an update it decides to skip skips
        // the plugins' own aliases with it. Four of the enabled plugins alias the two
        // methods below (FilterController, YEP_FootstepSounds, VE_FogAndOverlay and
        // YEP_SaveEventLocations), and TDDP_FluidTimestep owns updateMain.
        //---------------------------------------------------------------------

        // 5a. Cap the fixed timestep's catch up.
        if (CFG.maxSteps > 0 && typeof SceneManager !== 'undefined' &&
                typeof SceneManager._accumulator === 'number') {
            // Menus and the title hardly move, but were drawn after every step: with
            // nothing happening the GPU was 91% busy and the handheld at 85 C.
            var menuSteps = CFG.menuFps > 0 ? Math.round(60 / CFG.menuFps) : 1, undrawn = 0;
            SceneManager.updateMain = function () {
                var newTime = this.getTimeInMs();
                var frameTime = (newTime - this._currentTime) / 1000;
                if (frameTime > 0.25) frameTime = 0.25;
                this._currentTime = newTime;
                this._accumulator += frameTime;
                var steps = 0;
                while (this._accumulator >= this._dt && steps < CFG.maxSteps) {
                    // Only the last step before the render is ever seen. Code that only
                    // draws (the light mask, section 6) skips the steps before it. A scene
                    // change draws regardless: Scene_Map.terminate snapshots the map.
                    // So does the start of a fight, two steps in.
                    drawThisStep = steps + 1 >= CFG.maxSteps ||
                        this._accumulator - this._dt < this._dt || this.isSceneChanging() ||
                        !!this._scene && this._scene._encounterEffectDuration > 0;
                    this.updateInputData();
                    this.changeScene();
                    this.updateScene();
                    this._accumulator -= this._dt;
                    this._t += this._dt;
                    steps++;
                    // One logic step is one MV frame, as on the 60 Hz desktop the game
                    // was made for: play time (Game_System.playtime) is frameCount / 60,
                    // and the interpreter's freeze check and VE_BasicModule's battle log
                    // use a change in it to mean the next step. Left to Graphics.render,
                    // play time ran fast in menus and at half speed in a dungeon, and the
                    // two steps of one frame looked like the same step.
                    Graphics.frameCount++;
                }
                drawThisStep = true;
                // Drop the debt instead of carrying it. A frame that has already
                // overrun is the last one that should owe the next one a logic step,
                // and carrying it is what turns one slow frame into a stall.
                if (this._accumulator >= this._dt) this._accumulator = 0;
                perf.steps += steps;
                perf.frames++;
                // With vsync and the frame limit off (gl_args.txt) a menu runs this 80 to
                // 140 times a second against 60 logic steps, so up to half the frames
                // drawn were copies of the one before: nothing in MV moves outside a
                // logic step. Those are skipped, and the canvas keeps the last frame.
                undrawn += steps;
                var wait = undrawn < menuSteps && !(this._scene instanceof Scene_Map) &&
                    !(this._scene instanceof Scene_Battle);
                if ((steps > 0 && !wait) || CFG.renderIdle) {
                    undrawn = 0;
                    var fc = Graphics.frameCount;
                    this.renderScene();
                    Graphics.frameCount = fc;   // counted per step above
                }
                this.requestUpdate();
            };
            log('timestep capped at ' + CFG.maxSteps + ' logic step(s) per rendered frame' +
                (menuSteps > 1 ? ', menus drawn every ' + menuSteps + ' steps' : ''));
        } else if (CFG.maxSteps > 0) {
            log('no fixed timestep plugin here, SceneManager left alone');
        }

        // With the cap off the plugin's own loop runs, and the interesting number is
        // how many logic steps it puts in one rendered frame. Count them either way,
        // so FNH_MAX_STEPS=0 and =1 can be compared on the same scene.
        if (!(CFG.maxSteps > 0 && typeof SceneManager !== 'undefined' &&
                typeof SceneManager._accumulator === 'number') && typeof SceneManager !== 'undefined') {
            var _updateScene = SceneManager.updateScene;
            SceneManager.updateScene = function () {
                perf.steps++;
                return _updateScene.apply(this, arguments);
            };
        }

        // Is a character within a screen of the view: asked for every event and every
        // sprite on every step, through nine function calls each. This is the same sum
        // in one, for maps that don't loop.
        var near = function (c) { return c.isNearTheScreen(); };
        if (CFG.eventOpt && typeof Game_CharacterBase !== 'undefined' && engineNear &&
                engineNear.every(function (e) { return e[0][e[1]] === e[2]; })) {
            near = function (c) {
                var map = $gameMap;
                if ($dataMap.scrollType) return c.isNearTheScreen();
                var gw = Graphics.width, gh = Graphics.height, tw = map.tileWidth(), th = map.tileHeight();
                var px = (c._realX - map._displayX) * tw + tw / 2 - gw / 2;
                var py = (c._realY - map._displayY) * th + th / 2 - gh / 2;
                return px >= -gw && px <= gw && py >= -gh && py <= gh;
            };
        }

        // 5b. Off screen sprites.
        //
        // A sprite outside the view has nothing to show. The only states that outlive
        // the view are a requested animation and a balloon, so those keep updating.
        //
        // With FNH_REST_OPT, a sprite without an animation or a balloon also does nothing
        // - on a step that is not drawn: its update only copies what the character is now;
        // - while its character has no picture;
        // - outside the view itself, not just a screen away, once its picture is loaded and
        //   on the GPU. Those are marked as used, so that they stay there.
        if (CFG.cull >= 2 && typeof Sprite_Character !== 'undefined') {
            var _spriteUpdate = Sprite_Character.prototype.update;
            var restingSprites = CFG.restOpt && engineRest !== null && engineRest.sprites.every(unchanged);
            // These stand 622 pixels tall: their tops show while they are over a screen away.
            var TALL = /^\$(?:old_guardian|mechanism_of_depth|elevator|cross3)/, tall = {};
            var isTall = function (name) {
                var t = tall[name];
                return t === undefined ? (tall[name] = TALL.test(name)) : t;
            };
            // How far a shaken screen can show more than the view, and some to spare.
            var MARGIN = 96;
            var unseen = function (sprite, c) {
                var tile = c._tileId, map = $gameMap;
                if (sprite._tileId !== tile || sprite._characterName !== c._characterName ||
                        sprite._characterIndex !== c._characterIndex || sprite._tilesetId !== map._tilesetId) return false;
                if (tile === 0 && c._characterName === '') return true;
                if ($dataMap.scrollType || $gameScreen._zoomScale !== 1 || c._jumpCount > 0) return false;
                var bitmap = sprite.bitmap, tw = map.tileWidth(), th = map.tileHeight();
                if (!bitmap || !bitmap.isReady()) return false;
                var w = sprite.patternWidth() / 2 + MARGIN, h = sprite.patternHeight() + MARGIN;
                var x = (c._realX - map._displayX) * tw + tw / 2, y = (c._realY - map._displayY) * th + th;
                if (x + w >= 0 && x - w <= Graphics.width && y + MARGIN >= 0 && y - h <= Graphics.height) return false;
                var base = sprite.texture.baseTexture, r = Graphics._renderer;
                if (!base || !r || !r.textureGC || !base._glTextures[r.CONTEXT_UID]) return false;
                base.touched = r.textureGC.count;
                bitmap.touch();
                return true;
            };
            Sprite_Character.prototype.update = function () {
                var c = this._character;
                if (restingSprites && c && $gameMap && !c._animationId && !c._balloonId && !c._animationPlaying &&
                        !c._balloonPlaying && !this._animationSprites.length && !this._balloonSprite) {
                    if (!drawThisStep) return;
                    if (unseen(this, c)) {
                        perf.culledSpr++;
                        this.visible = false;
                        return;
                    }
                }
                if (c && $gameMap && !near(c) && !isTall(c._characterName) && !c.animationId() && !c.balloonId() &&
                        !this.isAnimationPlaying() && !this.isBalloonPlaying()) {
                    perf.culledSpr++;
                    // PIXI 4 does not cull: a visible sprite gets a transform, a sort and
                    // a batch slot wherever it is, ~250 of them on a dungeon map. Hidden,
                    // it costs the renderer nothing, and Sprite_Character.updateVisibility
                    // shows it again on its next real update.
                    this.visible = false;
                    return;
                }
                return _spriteUpdate.apply(this, arguments);
            };
            log('off screen sprite updates skipped' + (restingSprites ? ', and those not drawn' : ''));
        }

        // The tilemap sorts all its sprites before every picture. Mostly they are in order.
        if (CFG.restOpt && typeof Tilemap !== 'undefined' && Tilemap.prototype._sortChildren) {
            var _sortChildren = Tilemap.prototype._sortChildren;
            Tilemap.prototype._sortChildren = function () {
                for (var i = 1, list = this.children; i < list.length; i++) {
                    if (!(this._compareChildOrder(list[i - 1], list[i]) <= 0)) return _sortChildren.call(this);
                }
            };
        }

        // 5c. Off screen event logic.
        //
        // What vanilla MV does to an off screen event is updateStop (which counts
        // frames and drives a forced move route), updateMove if it is mid step,
        // updateAnimation, checkEventTriggerAuto and updateParallel. Game_Event's own
        // updateSelfMovement is already gated on isNearTheScreen in rpg_objects.js, so
        // random, approach and custom route events do not walk off screen in the
        // original game either. That leaves five states that are observable from
        // outside the view, and each is a reason to update below: a forced move route
        // (this game issues 16042 of them at other events), a running interpreter, an
        // autorun or parallel page, a step in progress, and a requested animation or
        // balloon. _stopCount is credited by hand so an event that comes back into
        // view is exactly as ready to move as it would have been.
        //
        // isNearTheScreen is generous: it is a box one whole screen out in every
        // direction, so an event has a screen of warning before it matters.
        if (CFG.cull >= 1 && typeof Game_Map !== 'undefined') {
            var keep = { screen: 0, forced: 0, moving: 0, page: 0, interp: 0, busy: 0, anim: 0 };
            perf.keep = keep;
            var needsUpdate = function (ev) {
                if (near(ev)) { keep.screen++; return true; }
                if (ev._moveRouteForcing) { keep.forced++; return true; }
                if (ev.isMoving() || ev.isJumping()) { keep.moving++; return true; }
                if (ev._trigger === 3 || ev._trigger === 4) { keep.page++; return true; }
                if (ev._interpreter && ev._interpreter.isRunning()) { keep.interp++; return true; }
                if (ev._locked || ev.isStarting()) { keep.busy++; return true; }
                if (ev.animationId() || ev.balloonId()) { keep.anim++; return true; }
                return false;
            };
            // Most events never move, on screen or off. For one that stands still, with no
            // step animation, script or chase going on, the update of the engine and of
            // the plugins that extend it comes down to two counters.
            var ECP = typeof Yanfly !== 'undefined' && Yanfly.ECP, E = Game_Event.prototype;
            var restingEvents = CFG.restOpt && engineRest !== null && !!ECP &&
                ECP.Game_Event_update === engineRest.eventUpdate &&
                /^function\s*\(\)\s*\{\s*Yanfly\.ECP\.Game_Event_update\.call\(this\);\s*this\.updateAlert\(\);\s*this\.updateReturnPhase\(\);\s*\}$/.test(E.update) &&
                /^function\s*\(\)\s*\{\s*if \(this\.preventSelfMovement\(\)\) return;/.test(E.updateSelfMovement) &&
                /^function\s*\(\)\s*\{\s*if \(this\._moveType === 0\) return true;/.test(E.preventSelfMovement) &&
                engineRest.events.every(unchanged);
            var atRest = function (ev) {
                return ev._moveType === 0 && !ev._moveRouteForcing && ev._trigger < 3 && !ev._interpreter &&
                    !ev._locked && !ev._starting && !ev._stepAnime &&
                    (ev._pattern < 3 ? ev._pattern : 1) === ev._originalPattern &&
                    ev._realX === ev._x && ev._realY === ev._y && ev._jumpCount === 0 &&
                    ev._animationCount < (9 - ev._moveSpeed) * 3 &&
                    !ev._chasePlayer && !ev._fleePlayer && !ev._alertPlayer && !ev._returnPhase;
            };
            Game_Map.prototype.updateEvents = function () {
                var evs = this.events();
                for (var i = 0; i < evs.length; i++) {
                    var ev = evs[i];
                    if (restingEvents && atRest(ev)) {
                        ev._stopCount++;
                        if (!ev._erased) ev._alertLock--;
                        perf.culledEv++;
                    } else if (needsUpdate(ev)) {
                        ev.update();
                    } else {
                        ev._stopCount++;
                        perf.culledEv++;
                    }
                }
                perf.seenEv += evs.length;
                // Common events are the map's parallel processes. There are a handful
                // of them and none of them has a position, so they always run.
                var ce = this._commonEvents;
                for (var j = 0; j < ce.length; j++) {
                    ce[j].update();
                }
            };
            log('off screen event updates skipped' + (restingEvents ? ', and those of events that stand still' : ''));
        }

        // 5d. Page condition refreshes.
        //
        // Game_Map.refresh re-evaluates the page conditions of every event on the map,
        // and any switch or variable change asks for one. Hunger and sanity tick
        // constantly here, so the profiler saw it run 320 times in ten seconds. The
        // work is deferred rather than dropped: _needsRefresh stays set, and
        // Game_Map.update asks again on the next frame.
        if (CFG.refreshMs > 0 && typeof Game_Map !== 'undefined') {
            var lastRefresh = -1e9;
            var _mapRefresh = Game_Map.prototype.refresh;
            Game_Map.prototype.refresh = function () {
                var now = performance.now();
                if (now - lastRefresh < CFG.refreshMs) {
                    this._needsRefresh = true;
                    perf.refreshSkipped++;
                    return;
                }
                lastRefresh = now;
                return _mapRefresh.apply(this, arguments);
            };
            var _mapSetup = Game_Map.prototype.setup;
            Game_Map.prototype.setup = function () {
                // A map that has just loaded refreshes at once, whatever the clock says.
                lastRefresh = -1e9;
                return _mapSetup.apply(this, arguments);
            };

            // MV assumes no refresh is ever pending when an event list starts. Deferred,
            // an autorun or parallel page that ends by setting its own self switch - the
            // way 9519 autorun and 1113 parallel pages in this game end - starts again on
            // its old page until the refresh comes through, and a chest opened twice in
            // that window pays out twice. Run on the real rpg_objects.js with refreshes
            // at 250 ms, a run-once autorun ran 10 times. So the one event about to
            // start or restart is brought up to date on its own first. That is a few
            // page condition checks, where the full refresh is all of them for every
            // event; the full refresh still waits for the clock.
            var refreshIfStale = function (ev) {
                var page = ev._pageIndex;
                ev.refresh();
                if (ev._pageIndex !== page) perf.staleStarts++;
            };
            // Autorun, action button and touch starts all run through here.
            var _setupStartingMapEvent = Game_Map.prototype.setupStartingMapEvent;
            Game_Map.prototype.setupStartingMapEvent = function () {
                if (this._needsRefresh) {
                    var evs = this._events, starts = this.fnhStarting || function (ev) { return ev.isStarting(); };
                    for (var i = 0; i < evs.length; i++) {
                        if (evs[i] && starts(evs[i])) refreshIfStale(evs[i]);
                    }
                }
                return _setupStartingMapEvent.apply(this, arguments);
            };
            // The player's own trigger checks read the page's trigger and priority, so
            // the events in front of or under the player are made current before them.
            var _startMapEvent = Game_Player.prototype.startMapEvent;
            Game_Player.prototype.startMapEvent = function (x, y) {
                if ($gameMap._needsRefresh && !$gameMap.isEventRunning()) {
                    var evs = $gameMap.eventsXy(x, y);
                    for (var i = 0; i < evs.length; i++) refreshIfStale(evs[i]);
                }
                return _startMapEvent.apply(this, arguments);
            };
            // A parallel page restarts its list the moment it ends.
            var _updateParallel = Game_Event.prototype.updateParallel;
            Game_Event.prototype.updateParallel = function () {
                if ($gameMap._needsRefresh && this._interpreter && !this._interpreter.isRunning()) {
                    refreshIfStale(this);
                }
                return _updateParallel.apply(this, arguments);
            };
            // Its refresh is one switch read, so it also runs for a common event that is
            // off, which would otherwise wait for the clock to start.
            var _commonEventUpdate = Game_CommonEvent.prototype.update;
            Game_CommonEvent.prototype.update = function () {
                if ($gameMap._needsRefresh && !(this._interpreter && this._interpreter.isRunning())) {
                    this.refresh();
                }
                return _commonEventUpdate.apply(this, arguments);
            };
            log('page condition refresh limited to one per ' + CFG.refreshMs + ' ms, ' +
                'events brought up to date before they start');
        }

        if (CFG.lightOpt) installLightmaskWork();
        if (CFG.eventOpt) installMetaNames();
        if (CFG.textOpt) installTextWork();
        if (CFG.seCache) installSeCache();
        if (CFG.musicStream) installMusicStream();
        if (CFG.buttons) installButtons();
        if (CFG.crashFix) installForcedActionFix();
        if (CFG.gpuOpt) installFewerPasses();

        if (process.env.FNH_FRAMEPROF === '1') installFrameProfiler();
    });

    //-------------------------------------------------------------------------
    // 5e. Event scripts
    //
    // The game keeps 69 parallel common events, up to 2300 commands long, and most of
    // them start over on every logic step, on every map. A CPU profile on the device
    // put half of a map's event time there, and most of that in work whose answer
    // never changes. Each piece below gives the engine's own answer without redoing
    // it. FNH_EVENT_OPT=0 turns the section off.
    //
    // Installed before the plugins load: these are replacements for engine functions,
    // so a plugin that wraps or replaces one still does.
    //-------------------------------------------------------------------------
    var engineNear = null;      // what isNearTheScreen is made of, before any plugin
    var engineRest = null;      // and what 5b and 5c leave out for things at rest
    var unchanged = function (e) { return e[0][e[1]] === e[2]; };
    function installEventWork() {
        if (typeof Game_Interpreter === 'undefined' || typeof Game_Actor === 'undefined' ||
                !Game_Interpreter.requestImages) return;

        if (typeof Sprite_Character !== 'undefined') {
            var originals = function (list) {
                var out = [];
                list.forEach(function (e) {
                    e[1].split(' ').forEach(function (k) { out.push([e[0], k, e[0][k]]); });
                });
                return out;
            };
            engineRest = {
                eventUpdate: Game_Event.prototype.update,
                events: originals([
                    [Game_CharacterBase.prototype, 'update updateStop updateAnimation updateAnimationCount animationWait ' +
                        'realMoveSpeed isDashing isMoving isJumping isStopping hasStepAnime pattern'],
                    [Game_Character.prototype, 'update updateStop'],
                    [Game_Event.prototype, 'updateStop isOriginalPattern checkEventTriggerAuto isMoving isJumping isStopping ' +
                        'updateAnimation updateAnimationCount animationWait realMoveSpeed isDashing hasStepAnime pattern']]),
                sprites: originals([
                    [Sprite_Character.prototype, 'update updateVisibility updateBitmap isImageChanged updateFrame ' +
                        'updateTileFrame updateCharacterFrame updatePosition updateAnimation updateBalloon updateOther ' +
                        'setupAnimation setupBalloon patternWidth patternHeight'],
                    [Sprite_Base.prototype, 'update updateVisibility updateAnimationSprites'],
                    [Sprite.prototype, 'update']])
            };
        }

        engineNear = [];
        [[Game_CharacterBase.prototype, 'isNearTheScreen scrolledX scrolledY'],
         [Game_Character.prototype, 'isNearTheScreen'], [Game_Event.prototype, 'isNearTheScreen'],
         [Game_Map.prototype, 'adjustX adjustY isLoopHorizontal isLoopVertical']].forEach(function (e) {
            e[1].split(' ').forEach(function (k) { engineNear.push([e[0], k, e[0][k]]); });
        });

        // Every Game_Interpreter.setup walks the whole list for images to preload.
        // Only these commands ask for one, so keep the list of those and pass the
        // engine that. A common event call counts if anything it leads to does.
        var ASKS = { 101: 1, 117: 1, 129: 1, 205: 1, 212: 1, 216: 1, 231: 1, 282: 1, 283: 1,
            284: 1, 322: 1, 323: 1, 336: 1, 337: 1 };
        var asking = new WeakMap();     // list -> { length, commands }
        var asksForImage = function (cmd, seen) {
            var p = cmd.parameters;
            if (!ASKS[cmd.code]) return false;
            if (cmd.code === 101) return p[0] !== '';
            if (cmd.code === 205) {
                return !!(p[1] && p[1].list && p[1].list.some(function (r) {
                    return r.code === Game_Character.ROUTE_CHANGE_IMAGE;
                }));
            }
            if (cmd.code === 117) {
                var ce = $dataCommonEvents[p[0]];
                if (!ce || seen.indexOf(p[0]) >= 0) return false;
                seen.push(p[0]);
                return ce.list.some(function (c) { return asksForImage(c, seen); });
            }
            return true;
        };
        // Asking again for images the cache still holds only marks them as used. One
        // outfit script asks for the same 119 on every step, so while nothing has
        // entered or left the cache, a list asks again every five seconds instead.
        var cacheChanges = 0;
        if (typeof ImageCache !== 'undefined' && ImageCache.prototype.add) {
            var _cacheAdd = ImageCache.prototype.add;   // also the only way anything is evicted
            ImageCache.prototype.add = function () {
                cacheChanges++;
                return _cacheAdd.apply(this, arguments);
            };
        } else {
            cacheChanges = NaN;                         // never equal: always ask
        }
        var _requestImages = Game_Interpreter.requestImages;
        Game_Interpreter.requestImages = function (list, commonList) {
            if (!list) return;
            var known = asking.get(list);
            if (!known || known.length !== list.length) {
                known = { length: list.length, commands: list.filter(function (c) { return asksForImage(c, []); }) };
                asking.set(list, known);
            }
            if (!known.commands.length) return;
            var now = performance.now(), cache = ImageManager._imageCache;
            if (known.changes === cacheChanges && known.cache === cache && now - known.asked < 5000) return;
            _requestImages.call(this, known.commands, commonList);
            known.changes = cacheChanges;
            known.cache = cache;
            known.asked = now;
        };

        // The engine builds the text 'command' + code for every command it runs and
        // looks the method up by it. Same lookup, with each name built once.
        var names = [];
        Game_Interpreter.prototype.executeCommand = function () {
            var command = this.currentCommand();
            if (command) {
                this._params = command.parameters;
                this._indent = command.indent;
                var code = command.code;
                var name = names[code];
                if (name === undefined) {
                    var o = {};
                    o['command' + code] = 1;
                    name = names[code] = Object.keys(o)[0];     // the interned copy
                }
                if (typeof this[name] === 'function') {
                    if (!this[name]()) return false;
                }
                this._index++;
            } else {
                this.terminate();
            }
            return true;
        };

        // Asked before every command. With no wait mode set the engine still compares
        // it with all twelve, then says no.
        var _updateWaitMode = Game_Interpreter.prototype.updateWaitMode;
        Game_Interpreter.prototype.updateWaitMode = function () {
            return this._waitMode === '' ? false : _updateWaitMode.call(this);
        };

        // "Actor has skill": the engine collects every trait of the actor, class,
        // equipment and states, filters them for added skills and builds the skill
        // list, for one yes or no. Look for the one skill instead, remembering which
        // skills each database entry adds. Only while everything that answer is made
        // of is still the engine's own.
        var A = Game_Actor.prototype, own = {};
        var PARTS = ['skills', 'addedSkills', 'traitsSet', 'traits', 'allTraits', 'traitObjects',
            'states', 'actor', 'currentClass', 'equips'];
        PARTS.forEach(function (k) { own[k] = A[k]; });
        var _battlerTraitObjects = Game_Battler.prototype.traitObjects;
        var untouched = null;
        var _hasSkill = A.hasSkill;
        var ADD = Game_BattlerBase.TRAIT_SKILL_ADD;
        var adds = new WeakMap();       // database entry -> ids of the skills it adds, or null
        var addsSkill = function (obj, id) {
            if (!obj) return false;
            var a = adds.get(obj);
            if (a === undefined) {
                a = obj.traits.filter(function (t) { return t.code === ADD; }).map(function (t) { return t.dataId; });
                adds.set(obj, a = a.length ? a : null);
            }
            return a !== null && a.indexOf(id) >= 0;
        };
        A.hasSkill = function (skillId) {
            if (untouched === null) {
                // First asked in game, when every plugin has had its say.
                untouched = Game_Battler.prototype.traitObjects === _battlerTraitObjects &&
                    PARTS.every(function (k) { return A[k] === own[k]; });
                if (!untouched) log('actor skill checks left to the engine, a plugin changes them');
            }
            if (!untouched || typeof skillId !== 'number' || !$dataSkills[skillId]) {
                return _hasSkill.apply(this, arguments);
            }
            if (this._skills.indexOf(skillId) >= 0) return true;
            if (addsSkill(this.actor(), skillId) || addsSkill(this.currentClass(), skillId)) return true;
            var i, list = this._equips;
            for (i = 0; i < list.length; i++) if (addsSkill(list[i].object(), skillId)) return true;
            list = this._states;
            for (i = 0; i < list.length; i++) if (addsSkill($dataStates[list[i]], skillId)) return true;
            return false;
        };
        // Most of the parallel scripts have no wait in them: "is greater magic
        // available?" asks the same things and sets the same switches to what they
        // already are, on every step. When a run used only the plain commands in note()
        // below and left everything it touched as it found it (some switch a thing off
        // and on again), running it again would too, for as long as everything it read
        // or wrote still has the value it had. So remember those values, and while they
        // hold, don't run it. Any other command, any lasting change, any other kind of
        // value: it runs as always.
        var SW = 0, VAR = 1, SELF = 2, ACTOR = 3, PARTY = 4, BRANCH = 5,
            IMAGES = 6, LOOKS = 7, PLACE = 8, KEY = 9;
        var TAG = /<(?:Global|Global Meta|Local|Local Meta|Meta)>/i;    // see installMetaNames
        var plainNames = { switches: [], variables: [] };
        var isPlain = function (table, id) {
            var name = $dataSystem[table][id], known = plainNames[table];
            if (typeof name !== 'string') return false;
            if (known[id] !== name) {
                if (TAG.test(name)) return false;
                known[id] = name;
            }
            return true;
        };

        // A number that changes when anything an actor condition looks at changes.
        var stamps = new WeakMap(), imageStamps = new WeakMap(), stampCount = 0;
        var restamp = function (stamps, owner, now, n) {
            var s = stamps.get(owner), same = !!s && s.values.length === n;
            for (var i = 0; same && i < n; i++) same = s.values[i] === now[i];
            if (same) return s.stamp;
            stamps.set(owner, { values: now.slice(0, n), stamp: ++stampCount });
            return stampCount;
        };
        var scratch = [];
        var actorStamp = function (id) {
            var a = $gameActors.actor(id), n = 0, i, list;
            if (!a) return 0;
            scratch[n++] = a._classId;
            list = a._skills;
            for (i = 0; i < list.length; i++) scratch[n++] = list[i];
            scratch[n++] = 'equips';
            list = a._equips;
            for (i = 0; i < list.length; i++) { scratch[n++] = list[i]._dataClass; scratch[n++] = list[i]._itemId; }
            scratch[n++] = 'states';
            list = a._states;
            for (i = 0; i < list.length; i++) scratch[n++] = list[i];
            return restamp(stamps, a, scratch, n);
        };
        var partyStamp = function () {
            var n = 0, list = $gameParty._actors;
            scratch[n++] = $gameParty._inBattle;
            for (var i = 0; i < list.length; i++) scratch[n++] = list[i];
            return restamp(stamps, $gameParty, scratch, n);
        };
        // What Change Actor Images sets, and what $gamePlayer.refresh() copies from the
        // actors to the player and followers on the map: both sides of it, so a sprite
        // that something else has changed counts too.
        var imagesStamp = function (id) {
            var a = $gameActors.actor(id), n = 0;
            if (!a) return 0;
            scratch[n++] = a._characterName; scratch[n++] = a._characterIndex;
            scratch[n++] = a._faceName; scratch[n++] = a._faceIndex; scratch[n++] = a._battlerName;
            return restamp(imageStamps, a, scratch, n);
        };
        var looksStamp = function () {
            var n = 0, i, c, a, fs = $gamePlayer._followers, list = fs._data;
            var ids = $gameParty._actors;
            scratch[n++] = fs._visible; scratch[n++] = $gameParty._inBattle;
            for (i = -1; i < list.length; i++) {
                c = i < 0 ? $gamePlayer : list[i];
                scratch[n++] = c._tileId; scratch[n++] = c._characterName;
                scratch[n++] = c._characterIndex; scratch[n++] = c._isObjectCharacter;
                if (c._actorId !== undefined) {         // HIME_GuestFollowers
                    a = $gameActors.actor(c._actorId);
                    scratch[n++] = a && a._characterName; scratch[n++] = a && a._characterIndex;
                }
            }
            for (i = 0; i < ids.length; i++) {
                a = $gameActors.actor(ids[i]);
                scratch[n++] = ids[i]; scratch[n++] = a && a._hidden;
                scratch[n++] = a && a._characterName; scratch[n++] = a && a._characterIndex;
            }
            return restamp(imageStamps, $gamePlayer, scratch, n);
        };
        var valueOf = function (kind, id, it) {
            switch (kind) {
            case SW: return !!$gameSwitches._data[id];
            case VAR: return $gameVariables._data[id] || 0;
            case SELF: return !!$gameSelfSwitches._data[id];
            case ACTOR: return actorStamp(id);
            case PARTY: return partyStamp();
            case IMAGES: return imagesStamp(id);
            case LOOKS: return looksStamp();
            case PLACE: return it.gameDataOperand(5, id >> 3, id & 7);
            case KEY: return Input.isPressed(id);
            default: return it._branch[id];         // how an earlier If came out
            }
        };

        // Adds what a command reads and writes to seen, as kind, id and the value before
        // the script first touched it. False if it is not one of the commands this can
        // vouch for. ifs: the indents whose If came out during this run.
        var note = function (it, cmd, seen, ifs) {
            var p = cmd.parameters, i;
            var add = function (kind, id) {
                for (var k = 0; k < seen.length; k += 3) if (seen[k + 1] === id && seen[k] === kind) return true;
                if (kind === SW && !isPlain('switches', id)) return false;
                if (kind === VAR && !isPlain('variables', id)) return false;
                var v = valueOf(kind, id, it);
                if (v !== null && typeof v === 'object') return false;
                seen.push(kind, id, v);
                return true;
            };
            var selfKey = function (letter) { return String([it._mapId, it._eventId, letter]); };
            switch (cmd.code) {
            case 0: case 108: case 408: case 412:
                return true;
            case 411:
                return ifs.indexOf(cmd.indent) >= 0 || add(BRANCH, cmd.indent);
            case 111:
                if (ifs.indexOf(cmd.indent) < 0) ifs.push(cmd.indent);
                if (p[0] === 0) return add(SW, p[1]);
                if (p[0] === 1) return add(VAR, p[1]) && (p[2] === 0 || add(VAR, p[3]));
                if (p[0] === 2) return it._eventId > 0 && add(SELF, selfKey(p[1]));
                if (p[0] === 4 && $gameActors.actor(p[1])) {
                    if (p[2] === 0) return add(PARTY, 0);
                    if (p[2] >= 3 && p[2] <= 6) return add(ACTOR, p[1]);
                }
                if (p[0] === 11) return add(KEY, p[1]);
                return false;
            case 121:
                for (i = p[0]; i <= p[1]; i++) if (!add(SW, i)) return false;
                return true;
            case 122:
                if (p[3] === 1) {
                    if (!add(VAR, p[4])) return false;
                } else if (p[3] === 3 && p[4] === 5 && p[6] >= 0 && p[6] <= 4) {
                    // Where a character is. 0 is this event, which only it can say.
                    if (typeof p[5] !== 'number' || (p[5] === 0 && it._depth > 0)) return false;
                    if (!add(PLACE, p[5] * 8 + p[6])) return false;
                } else if (p[3] !== 0) {
                    return false;
                }
                for (i = p[0]; i <= p[1]; i++) if (!add(VAR, i)) return false;
                return true;
            case 123:
                return it._eventId > 0 && add(SELF, selfKey(p[0]));
            case 322:
                return add(LOOKS, 0) && (!$gameActors.actor(p[0]) || add(IMAGES, p[0]));
            case 355:
                // The three scripts the outfit events are full of; no others.
                if (it.nextEventCode() === 655) return false;
                if (/^\s*\$gamePlayer\.refresh\(\);?\s*$/.test(p[0])) return add(LOOKS, 0);
                var m = /^\s*\$gameActors\.actor\(0*([1-9]\d*)\)\.set(?:Character|Face)Image\('[^'\\]*', *\d+\);?\s*$/.exec(p[0]);
                // A leading 0 makes it octal if it can be: only digits that read the same.
                return !!m && m[1].length === 1 && m[1] < '8' && !!$gameActors.actor(+m[1]) &&
                    add(LOOKS, 0) && add(IMAGES, +m[1]);
            }
            return false;
        };
        var holds = function (seen, it) {
            for (var i = 0; i < seen.length; i += 3) {
                if (valueOf(seen[i], seen[i + 1], it) !== seen[i + 2]) return false;
            }
            return true;
        };

        // The above describes the engine's versions of these. A plugin that has its
        // own turns the whole thing off.
        var I = Game_Interpreter.prototype, engine = [];
        [[I, 'update updateChild updateWait updateWaitCount executeCommand currentCommand terminate skipBranch ' +
            'isRunning checkFreeze command117 setupChild command230 wait command108 command111 command121 command122 command123 command411 operateVariable ' +
            'command322 command355 nextEventCode isOnCurrentMap'],
         [A, 'hasSkill hasWeapon hasArmor weapons armors isStateAffected ' + PARTS.join(' ')],
         [A, 'setCharacterImage setFaceImage setBattlerImage characterName characterIndex isAppeared'],
         [Game_Player.prototype, 'refresh setImage'], [Game_Followers.prototype, 'refresh forEach isVisible'],
         [Game_Follower.prototype, 'refresh setImage actor isVisible'],
         [Game_Party.prototype, 'members allMembers battleMembers maxBattleMembers leader inBattle'],
         [Game_Actors.prototype, 'actor'],
         [Game_SelfSwitches.prototype, 'value'],
         [Game_Switches.prototype, 'onChange'], [Game_Variables.prototype, 'onChange'],
         [Game_Map.prototype, 'requestRefresh']].forEach(function (e) {
            e[1].split(' ').forEach(function (k) { engine.push([e[0], k, e[0][k]]); });
        });
        var canSkip = null;

        // Follows a script from where it is until it ends or waits, noting what it reads
        // and writes. False if it did anything note() can't vouch for; the script is
        // then part way, and it.update() carries on exactly as it would have.
        var follow = function (it, seen, ifs, called) {
            while (it.isRunning()) {
                if (SceneManager.isSceneChanging()) return false;
                var cmd = it.currentCommand();
                if (cmd && cmd.code === 117) {          // calls another script
                    it.executeCommand();
                    var child = it._childInterpreter;
                    if (child) {
                        // Its Ifs are its own, and it starts with none decided.
                        if (!follow(child, seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], true)) return false;
                        it._childInterpreter = null;    // as updateChild does
                    }
                } else if (cmd && cmd.code === 230) {   // waits: counts down from this step on
                    if (called) return false;           // the caller's update() counts for both
                    it.executeCommand();
                    if (it.updateWait()) return true;
                } else {
                    if (cmd && !note(it, cmd, seen, ifs)) return false;
                    it.executeCommand();
                }
            }
            return true;
        };

        // Each stretch of a script, from the top or from after a wait to its end or the
        // next wait, is remembered on its own. Kept outside the game's objects, which
        // are written to the save file.
        var scripts = new WeakMap();    // Game_CommonEvent or Game_Event -> its stretches
        var runStretch = function (owner, it, top, list, eventId) {
            if (canSkip === null) {
                var changed = engine.filter(function (e) { return e[0][e[1]] !== e[2]; });
                canSkip = !changed.length;
                log(canSkip ? 'event scripts: a script that would change nothing is not run again' :
                    'event scripts: all of them run, a plugin changes ' +
                    changed.map(function (e) { return e[1]; }).join(', '));
            }
            var own = scripts.get(owner);
            if (!own || own.it !== it || own.list !== list) {
                scripts.set(owner, own = { it: it, list: list, at: [], top: null, last: null });
            }
            var r = top ? own.top : own.at[it._index];
            if (!r) {
                r = { seen: null, misses: 0, asked: false, images: false, list: null, index: 0, wait: 0,
                    params: null, indent: 0, comments: '', ifs: null, branch: null };
                if (top) own.top = r; else own.at[it._index] = r;
            }
            var mapId = $gameMap.mapId();
            if (r.seen !== null && it._mapId === mapId && !SceneManager.isSceneChanging() && holds(r.seen, it)) {
                // Leave the interpreter as the run would have. If the last thing it did
                // was this same run to the end, it is that way already.
                if (r.images) Game_Interpreter.requestImages(list);
                if (own.last !== r || r.list) {
                    if (top) {
                        it.clear();
                        it._mapId = mapId;
                        it._eventId = eventId || 0;
                    }
                    it._list = r.list;
                    it._index = r.index;
                    it._waitCount = r.wait;
                    it._params = r.params;
                    it._indent = r.indent;
                    it._comments = r.comments;
                    for (var k = 0; k < r.ifs.length; k++) it._branch[r.ifs[k]] = r.branch[k];
                }
                own.last = r;
                if (r.asked) $gameMap.requestRefresh();
                perf.scriptsSkipped++;
                return;
            }
            r.seen = null;
            own.last = null;
            if (top) {
                if (eventId === undefined) it.setup(list); else it.setup(list, eventId);
            }
            // One that keeps turning out to do something is only looked at now and then.
            if (!canSkip || (r.misses >= 4 && r.misses++ % 32)) return it.update();

            var map = $gameMap, needed = map._needsRefresh, seen = [], ifs = [];
            map._needsRefresh = false;
            var done = follow(it, seen, ifs);
            var asked = map._needsRefresh;
            map._needsRefresh = needed || asked;
            if (!done) {
                r.misses++;
                return it.update();     // the rest of it, from where it is
            }
            if (!holds(seen, it)) {
                r.misses++;             // it ran, and something is different now
                return;
            }
            r.misses = 0;
            r.seen = seen; r.asked = asked; r.list = it._list; r.index = it._index;
            r.wait = it._waitCount; r.params = it._params; r.indent = it._indent; r.comments = it._comments;
            r.ifs = ifs; r.branch = ifs.map(function (i) { return it._branch[i]; });
            var known = asking.get(list);
            r.images = top && !!(known && known.commands.length);
            own.last = r;
        };
        var atStretch = function (it) {
            return it._waitCount === 0 && it._waitMode === '' && !it._childInterpreter;
        };
        Game_CommonEvent.prototype.update = function () {
            var it = this._interpreter;
            if (!it) return;
            if (!it.isRunning()) runStretch(this, it, true, this.list());
            else if (atStretch(it)) runStretch(this, it, false, it._list);
            else it.update();
        };
        Game_Event.prototype.updateParallel = function () {
            var it = this._interpreter;
            if (!it) return;
            if (it.isRunning()) {
                if (atStretch(it)) runStretch(this, it, false, it._list, this._eventId);
                else it.update();
                return;
            }
            // HIME_FollowerEventTouch hands a touch over when a script starts.
            if (this.touchedFollower && this.touchedFollower()) {
                it.setup(this.list(), this._eventId);
                return it.update();
            }
            runStretch(this, it, true, this.list(), this._eventId);
        };

        // These build a new array of every event on the map first, and the first of them
        // is asked several times a step.
        var M = Game_Map.prototype, _mapEvents = M.events;
        var _anyStarting = M.isAnyEventStarting, _eventsXy = M.eventsXy, _eventsXyNt = M.eventsXyNt;
        var _isStarting = Game_Event.prototype.isStarting;
        var starting = function (ev) {
            return ev._starting === undefined || ev.isStarting !== _isStarting ? ev.isStarting() : ev._starting;
        };
        // Only Game_Event.start raises the flag, so once no event had it, none has until
        // the next start. A new map or a loaded game has a new list of events.
        var noneStarting = null, _start = Game_Event.prototype.start;
        if (CFG.restOpt) {
            Game_Event.prototype.start = function () {
                noneStarting = null;
                return _start.apply(this, arguments);
            };
        }
        M.isAnyEventStarting = function () {
            if (this.events !== _mapEvents) return _anyStarting.call(this);
            var evs = this._events;
            if (noneStarting === evs) return false;
            for (var i = 0; i < evs.length; i++) {
                if (evs[i] && starting(evs[i])) return true;
            }
            if (CFG.restOpt) noneStarting = evs;
            return false;
        };
        var _setupStarting = M.setupStartingMapEvent;
        M.setupStartingMapEvent = function () {
            if (this.events !== _mapEvents) return _setupStarting.call(this);
            if (noneStarting === this._events) return false;
            for (var i = 0, evs = this._events; i < evs.length; i++) {
                var event = evs[i];
                if (event && starting(event)) {
                    event.clearStartingFlag();
                    this._interpreter.setup(event.list(), event.eventId());
                    return true;
                }
            }
            return false;
        };
        // The engine looks through all common events for the autorun ones on every step.
        var _setupAutorun = M.setupAutorunCommonEvent, autorunOf = null, autorun = [];
        if (CFG.restOpt) {
            M.setupAutorunCommonEvent = function () {
                if (autorunOf !== $dataCommonEvents) {
                    autorunOf = $dataCommonEvents;
                    autorun = $dataCommonEvents.filter(function (e) { return e && e.trigger === 1; });
                }
                for (var i = 0; i < autorun.length; i++) {
                    if ($gameSwitches.value(autorun[i].switchId)) return _setupAutorun.call(this);
                }
                return false;
            };
        }
        M.fnhStarting = starting;
        M.eventsXy = function (x, y) {
            if (this.events !== _mapEvents) return _eventsXy.call(this, x, y);
            for (var i = 0, evs = this._events, at = []; i < evs.length; i++) {
                if (evs[i] && evs[i].pos(x, y)) at.push(evs[i]);
            }
            return at;
        };
        M.eventsXyNt = function (x, y) {
            if (this.events !== _mapEvents) return _eventsXyNt.call(this, x, y);
            for (var i = 0, evs = this._events, at = []; i < evs.length; i++) {
                if (evs[i] && evs[i].posNt(x, y)) at.push(evs[i]);
            }
            return at;
        };
        log('event scripts: image scans, command lookups and skill checks remembered');
    }

    //-------------------------------------------------------------------------
    // 4g. Going in and out of menus and fights
    //
    // MV throws the map screen away whenever a menu or a fight opens, and on the way
    // back reads the map file again and builds everything anew: on the device one frame
    // of 0.4-0.7 s every time, for the same map with the same events. Three parts:
    //
    // - The map's sprites are kept meanwhile and put back. Only if it is still the same
    //   game, map and list of characters, and never after a transfer; otherwise they are
    //   built as before. Each sprite follows its character at every step anyway, so
    //   whatever changed in between shows. The map file's data is kept with them, less
    //   anything plugins have added to it since it was read (YEP_SaveEventLocations
    //   marks it, and reading it again used to lose the mark).
    // - A hundred picture sprites were made for every map and fight, and updated at
    //   every step, nearly all without a picture. They are now made at the step a
    //   picture is shown, in the same order. FilterController addresses them by position,
    //   so with FNH_FILTERS on all hundred are made.
    // - The picture behind a menu was drawn to a texture, read back and converted in
    //   JavaScript. It is now drawn to the canvas and copied from there.
    // FNH_KEEP_MAP=0 turns this off.
    //-------------------------------------------------------------------------
    function installSceneReuse() {
        if (typeof Scene_Map === 'undefined' || typeof Spriteset_Map === 'undefined' ||
                typeof DataManager === 'undefined' || typeof SceneManager === 'undefined') return;
        var kept = null, dataKeys = null, stats = { kept: 0, built: 0 };

        var _onLoad = DataManager.onLoad;
        DataManager.onLoad = function (object) {
            var r = _onLoad.apply(this, arguments);
            if (object && object === $dataMap) dataKeys = Object.keys(object);
            return r;
        };
        // The characters Spriteset_Map.createCharacters makes sprites for, in its order.
        var characters = function () {
            var list = $gameMap.events().concat($gameMap.vehicles());
            $gamePlayer.followers().reverseEach(function (f) { list.push(f); });
            list.push($gamePlayer);
            return list;
        };
        var fits = function (k) {
            if (!k || !$gameMap || k.map !== $gameMap || k.id !== $gameMap.mapId() || k.data !== $dataMap || !dataKeys) return false;
            var sprites = k.spriteset._characterSprites, list = characters();
            return !!sprites && sprites.length === list.length &&
                list.every(function (c, i) { return sprites[i]._character === c; });
        };

        var _terminate = Scene_Map.prototype.terminate;
        Scene_Map.prototype.terminate = function () {
            var r = _terminate.apply(this, arguments);
            kept = this._spriteset && $dataMap && !SceneManager.isNextScene(Scene_Map) && !$gamePlayer.isTransferring() ?
                { spriteset: this._spriteset, map: $gameMap, id: $gameMap.mapId(), data: $dataMap } : null;
            return r;
        };
        var _loadMapData = DataManager.loadMapData;
        DataManager.loadMapData = function (mapId) {
            if (kept && kept.id === mapId && !$gamePlayer.isTransferring() && fits(kept)) {
                Object.keys($dataMap).forEach(function (k) { if (dataKeys.indexOf(k) < 0) delete $dataMap[k]; });
                return;
            }
            kept = null;
            return _loadMapData.apply(this, arguments);
        };
        var _createSpriteset = Scene_Map.prototype.createSpriteset;
        Scene_Map.prototype.createSpriteset = function () {
            var k = kept;
            kept = null;
            if (this._transfer || !fits(k)) {
                stats.built++;
                return _createSpriteset.apply(this, arguments);
            }
            stats.kept++;
            this._spriteset = k.spriteset;
            // A fight's opening hides them.
            this._spriteset._characterSprites.forEach(function (s) { if (s._hiding) s.show(); });
            this._spriteset.update();
            this.addChild(this._spriteset);
            if (decodeSoon) redecode(this._spriteset);
        };
        // The pictures whose textures were let go meanwhile, decoded in the background (4f)
        // before the first frame needs them. Building the sprites anew used to ask for them.
        var redecode = function (node) {
            if (!node.visible || !node.renderable) return;
            if (node._bitmap) decodeSoon(node._bitmap);
            if (Array.isArray(node.bitmaps)) node.bitmaps.forEach(decodeSoon);
            for (var i = 0; i < node.children.length; i++) redecode(node.children[i]);
        };
        // Back at the title, or dead: that map is not coming back.
        var _onSceneStart = SceneManager.onSceneStart;
        SceneManager.onSceneStart = function () {
            var s = this._scene;
            if (kept && (s instanceof Scene_Title || s instanceof Scene_Gameover)) kept = null;
            return _onSceneStart.apply(this, arguments);
        };

        if (CFG.filters < 1 && typeof Sprite_Picture !== 'undefined' && Spriteset_Base.prototype.createPictures) {
            Spriteset_Base.prototype.createPictures = function () {
                var box = new Sprite(), width = Graphics.boxWidth, height = Graphics.boxHeight, made = [];
                box.setFrame((Graphics.width - width) / 2, (Graphics.height - height) / 2, width, height);
                var fill = function () {
                    var shown = $gameScreen._pictures, first = $gameScreen.realPictureId(0), n = $gameScreen.maxPictures();
                    for (var i = 1; i <= n; i++) {
                        if (!shown[first + i] || made[i]) continue;
                        made[i] = new Sprite_Picture(i);
                        var place = 0;
                        for (var j = 1; j < i; j++) if (made[j]) place++;
                        box.addChildAt(made[i], place);
                    }
                };
                box.update = function () { fill(); Sprite.prototype.update.call(this); };
                this._pictureContainer = box;
                fill();
                this.addChild(box);
            };
        }

        var _snap = Bitmap.snap;
        Bitmap.snap = function (stage) {
            var r = Graphics._renderer, view = r && r.view, w = Graphics.width, h = Graphics.height;
            if (!stage || !Graphics.isWebGL() || !view || view.width !== w || view.height !== h || r.resolution !== 1) {
                return _snap.apply(this, arguments);
            }
            var bitmap = new Bitmap(w, h);
            r.render(stage);
            stage.worldTransform.identity();
            bitmap._context.drawImage(view, 0, 0);
            bitmap._setDirty();
            return bitmap;
        };
        if (process.env.FNH_FRAMEPROF === '1' || CFG.verbose) {
            var lastLine = '';
            setInterval(function () {
                var line = 'map screen: built ' + stats.built + ' times, kept ' + stats.kept + ' times';
                if (line !== lastLine) { lastLine = line; log(line); }
            }, 30000);
        }
        log('map screen kept while a menu or a fight is up');
    }

    //-------------------------------------------------------------------------
    // 4c. Window backgrounds and frames
    //
    // A window paints its background and frame into new bitmaps every time its size,
    // skin or tone is set - three times over while it is being created - and tints the
    // background by reading its pixels back from the GPU, which stalls this one for as
    // long as it takes to finish everything it was given. A map has a dozen windows,
    // and creating them was 70% of the time a map took to appear. So paint when the
    // window is first drawn rather than each time something is set, and let windows of
    // one size, skin and tone share the bitmap: nothing draws on it afterwards.
    // FNH_WINDOW_OPT=0 turns this off.
    //-------------------------------------------------------------------------
    //-------------------------------------------------------------------------
    // 4d. Tilemap textures
    //
    // pixi-tilemap packs tileset images four to a 2048x2048 texture and makes four of
    // those up front: 64 MB of GPU memory, which on this board is RAM. Image number i
    // goes to texture i >> 2 (quarter i & 3), and MV has nine (A1-A5, B-E), so the
    // fourth texture is never written or read. Fear & Hunger's tilesets use five or
    // six of the nine (A5 and B-E nearly everywhere), which leaves the first texture
    // empty and the third holding one image. So the images a tileset does use are
    // numbered from 0 when the tilemap is given them, each tile's number is changed
    // to match, and two textures are made. Which tileset uses how many is read from
    // Tilesets.json before the textures are made; if any uses more than eight, or the
    // file cannot be read, it is three textures and MV's own numbering. The shader
    // takes the count too, so it simply has fewer samplers. Part of FNH_MEM_OPT.
    //-------------------------------------------------------------------------
    function tilesetImagesMost() {
        try {
            var text = require('fs').readFileSync(require('path').join(process.cwd(), 'www', 'data', 'Tilesets.json'), 'utf8');
            var re = /"tilesetNames"\s*:\s*\[([^\]]*)\]/g, m, most = 0, n = 0;
            while ((m = re.exec(text))) {
                var used = (m[1].match(/"[^"]+"/g) || []).length;
                if (used > most) most = used;
                n++;
            }
            return n ? most : 0;
        } catch (e) {
            return 0;
        }
    }

    function installTilemapTextures() {
        var TR = typeof PIXI !== 'undefined' && PIXI.tilemap && PIXI.tilemap.TileRenderer;
        if (!TR || !TR.prototype.onContextChange || !TR.prototype.bindTextures) return;
        var RL = PIXI.tilemap.RectTileLayer && PIXI.tilemap.RectTileLayer.prototype;
        var most = tilesetImagesMost();
        var pack = most > 0 && most <= 8 && !!RL && !!RL.addRect && typeof ShaderTilemap !== 'undefined' &&
            !!ShaderTilemap.prototype.refreshTileset;
        var want = pack ? 2 : 3;
        var _onContextChange = TR.prototype.onContextChange;
        TR.prototype.onContextChange = function () {
            if (this.maxTextures === 4) this.maxTextures = want;
            return _onContextChange.apply(this, arguments);
        };
        if (!pack) {
            log('tilemap: three 2048x2048 textures instead of four (16 MB less)' +
                (most > 8 ? '; a tileset uses ' + most + ' images' : most ? '' : '; Tilesets.json not read'));
            return;
        }
        var _addRect = RL.addRect;
        RL.addRect = function (textureId, u, v, x, y, tileWidth, tileHeight, animX, animY) {
            var slot = this._fnhSlot;
            if (slot && textureId >= 0) {
                textureId = slot[textureId];
                if (!(textureId >= 0)) return this;     // an image the tileset does not have: MV draws nothing
            }
            return _addRect.call(this, textureId, u, v, x, y, tileWidth, tileHeight, animX, animY);
        };
        ShaderTilemap.prototype.refreshTileset = function () {
            var bitmaps = this.bitmaps, slot = [], textures = [];
            for (var i = 0; i < bitmaps.length; i++) {
                var b = bitmaps[i];
                if (b && b._url && textures.length < 8) {
                    slot[i] = textures.length;
                    textures.push(b._baseTexture ? new PIXI.Texture(b._baseTexture) : b);
                } else {
                    slot[i] = -1;
                }
            }
            [this.lowerLayer, this.upperLayer].forEach(function (layer) {
                layer.setBitmaps(textures);
                layer.children.forEach(function (child) { child._fnhSlot = slot; });
            });
            // Tiles already laid out carry the old numbers.
            var key = slot.join();
            if (this._fnhSlotKey !== undefined && this._fnhSlotKey !== key) this._needsRepaint = true;
            this._fnhSlotKey = key;
        };
        log('tilemap: two 2048x2048 textures instead of four (32 MB less), tileset images numbered by use (at most ' + most + ')');
    }

    //-------------------------------------------------------------------------
    // 4e. Letting go of the last scene
    //
    // A fight or a new map brings 30-60 MB of textures, while the scene before it
    // still holds its own: PIXI frees a texture only after it has gone unused for a
    // while, and a canvas's GPU memory goes only when JavaScript collects it, which
    // V8 is in no hurry to do because the canvas looks small to it. On this board
    // the overlap pushed the game into swap for 10-15 s at every fight. So a few
    // frames into each new scene, every texture the new scene has not drawn is
    // dropped (anything drawn later is uploaded again then, as PIXI does anyway).
    // Menus are left out, and so is the map coming back from one: little is freed
    // then. The load screen counts as a way in, not a menu: a loaded save leaves the
    // title's pictures behind. (The save screen still counts as a menu.) Part of
    // FNH_MEM_OPT.
    // This used to run the garbage collector once as well. On the device that held
    // the screen 0.3-0.95 s at every fight start and every return to the map, and
    // five fights without it ended with the same memory (avail 272 MB against 268,
    // GPU 200 MB against 199, less in swap), so V8 and Blink were collecting the
    // canvases in time on their own.
    //-------------------------------------------------------------------------
    function installSceneCleanup() {
        if (typeof SceneManager === 'undefined' || !SceneManager.onSceneStart || !Graphics.render) return;
        var FRAMES = 3;
        var pending = false, startCount = 0;
        var _onSceneStart = SceneManager.onSceneStart;
        SceneManager.onSceneStart = function () {
            var r = _onSceneStart.apply(this, arguments);
            var gc = Graphics._renderer && Graphics._renderer.textureGC;
            var sc = this._scene, prev = this._previousClass;
            var menu = typeof Scene_MenuBase !== 'undefined' ? Scene_MenuBase : null;
            var load = typeof Scene_Load !== 'undefined' ? Scene_Load : null;
            var fromMenu = !!prev && !!menu && (prev === menu || prev.prototype instanceof menu) &&
                !(load && (prev === load || prev.prototype instanceof load));
            pending = !!gc && !(menu && (sc instanceof menu || fromMenu));
            if (pending) startCount = gc.count;
            return r;
        };
        var _render = Graphics.render;
        Graphics.render = function () {
            var r = _render.apply(this, arguments);
            var gc = pending && this._renderer && this._renderer.textureGC;
            if (gc && gc.count - startCount >= FRAMES) {
                pending = false;
                var t0 = performance.now();
                var tm = this._renderer.textureManager;
                var before = tm && tm._managedTextures ? tm._managedTextures.length : 0;
                var idle = gc.maxIdle;
                // run() drops textures with count - touched > maxIdle; this way, all
                // the ones not drawn since the scene started.
                gc.maxIdle = gc.count - startCount - 1;
                try { gc.run(); } finally { gc.maxIdle = idle; }
                var after = tm && tm._managedTextures ? tm._managedTextures.length : 0;
                if (CFG.verbose || process.env.FNH_FRAMEPROF === '1') {
                    log('scene start: ' + (before - after) + ' of ' + before + ' textures let go (' +
                        (performance.now() - t0).toFixed(0) + ' ms)');
                }
            }
            return r;
        };
        log('scene changes: the last scene\'s textures let go');
    }

    //-------------------------------------------------------------------------
    // 4f. Decoding big pictures off the game's thread
    //
    // WebGL takes a picture as an <img>, and the first time a texture is made from
    // one Chromium decodes the PNG right there, on the thread that runs the game. On
    // the device a fight's two 2074x1382 battler sheets took 0.24-0.64 s each that
    // way and its two backgrounds 0.07 s each, all in the fight's first frame; back
    // on the map its tilesets and characters went the same way (their textures are
    // let go during the fight, 4e). createImageBitmap on the file's bytes decodes on
    // Chromium's worker threads instead, while the scene is still being built.
    //
    // So while a scene is being built (not a menu, not the map coming back from one),
    // each picture of 256x256 or more it asks for whose texture is not on the GPU is
    // decoded in the background. The scene starts when those are done, or after 2 s
    // at most, and the screen stays on its last frame meanwhile rather than showing
    // the loading picture. The texture is then made from the decoded copy, and the
    // copy is let go at once; one that no texture asked for goes after 5 s. A
    // decoded battler sheet uploaded in 44-57 ms, and over five fights the uploads
    // took 7.5 s instead of 14.3 s. The texture is the same byte for byte (read back
    // and compared on the device). The decoded copy is used only for what it can
    // stand in for exactly: a plain PNG under www/, uploaded as RGBA bytes with
    // premultiplied alpha, no flip and the browser's own colour handling, which is
    // how PIXI and the tilemap upload pictures. Anything else goes the usual way.
    // FNH_DECODE=0 turns this off.
    //-------------------------------------------------------------------------
    var decodeSoon = null;      // set by installImageDecode, used by the kept map screen (4g)
    function installImageDecode() {
        if (typeof createImageBitmap !== 'function' || typeof WebGLRenderingContext === 'undefined' ||
                typeof Bitmap === 'undefined' || !Bitmap.prototype._onLoad || typeof ImageManager === 'undefined' ||
                !ImageManager.loadBitmap || typeof Scene_Base === 'undefined' || typeof SceneManager === 'undefined') return;
        var fs = require('fs'), path = require('path');
        var ROOT = process.cwd();
        var MIN_PIXELS = 256 * 256, WAIT_MS = 2000, KEEP_MS = 5000;
        var RGBA = 0x1908, UNSIGNED_BYTE = 0x1401, FLIP_Y = 0x9240, PREMULTIPLY = 0x9241,
            COLORSPACE = 0x9243, BROWSER_DEFAULT = 0x9244;
        var ready = new WeakMap();      // img -> { img, src, bitmap, at }
        var asked = new WeakMap();      // img -> src being decoded or waiting to be used
        var live = [];                  // the entries in ready, oldest first
        var pending = 0, waitSince = 0, holdSince = 0, holding = false;
        var stats = { made: 0, used: 0, unused: 0, failed: 0, waits: 0, waitMs: 0 }, logged = '';

        var fileOf = function (src) {
            if (!/\.png$/i.test(src)) return null;
            var m = /^file:\/\/(\/.*)$/i.exec(src);
            if (m) return decodeURIComponent(m[1]);
            m = /^[a-z][a-z0-9+.-]*:\/\/[^\/]*\/(.*)$/i.exec(src);
            return m && /^www\//.test(m[1]) ? path.join(ROOT, decodeURIComponent(m[1])) : null;
        };
        var menu = function (cls) {
            return !!cls && typeof Scene_MenuBase !== 'undefined' &&
                (cls === Scene_MenuBase || cls.prototype instanceof Scene_MenuBase);
        };
        // MV marks the new scene as not started only after its create() has run, so
        // the scene that has really started is kept here instead.
        var startedScene = null;
        var _onSceneStart = SceneManager.onSceneStart;
        SceneManager.onSceneStart = function () {
            startedScene = this._scene;
            return _onSceneStart.apply(this, arguments);
        };
        var building = function () {
            var sc = SceneManager._scene;
            if (!sc || sc === startedScene || !Graphics.isWebGL()) return false;
            var prev = SceneManager._previousClass;
            var load = typeof Scene_Load !== 'undefined' ? Scene_Load : null;
            var fromMenu = menu(prev) && !(load && (prev === load || prev.prototype instanceof load));
            return !menu(sc.constructor) && !fromMenu;
        };
        var drop = function (e, used) {
            if (ready.get(e.img) === e) ready.delete(e.img);
            if (asked.get(e.img) === e.src) asked.delete(e.img);
            var i = live.indexOf(e);
            if (i >= 0) live.splice(i, 1);
            try { e.bitmap.close(); } catch (err) {}
            if (used) stats.used++; else stats.unused++;
        };
        var finish = function (img, src, bitmap) {
            if (--pending === 0) waitSince = 0;
            if (!bitmap || img.src !== src || bitmap.width !== img.naturalWidth || bitmap.height !== img.naturalHeight) {
                if (bitmap) bitmap.close();
                if (asked.get(img) === src) asked.delete(img);
                stats.failed++;
                return;
            }
            var e = { img: img, src: src, bitmap: bitmap, at: performance.now() };
            ready.set(img, e);
            live.push(e);
            stats.made++;
        };
        var start = function (bmp) {
            var img = bmp && bmp._image, bt = bmp && bmp._baseTexture, r = Graphics._renderer;
            if (!(img instanceof HTMLImageElement) || !img.complete || !bt || bt.source !== img) return;
            if (img.naturalWidth * img.naturalHeight < MIN_PIXELS) return;
            if (r && bt._glTextures && bt._glTextures[r.CONTEXT_UID]) return;     // already on the GPU
            var src = img.src;
            if (asked.get(img) === src) return;
            var file = fileOf(src);
            if (!file) return;
            asked.set(img, src);
            pending++;
            fs.readFile(file, function (err, buf) {
                if (err) return finish(img, src, null);
                createImageBitmap(new Blob([buf]), { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'default' })
                    .then(function (bitmap) { finish(img, src, bitmap); }, function () { finish(img, src, null); });
            });
        };

        decodeSoon = function (bmp) { if (bmp && bmp._loadingState === 'loaded' && Graphics.isWebGL()) start(bmp); };
        var _loadBitmap = ImageManager.loadBitmap;
        ImageManager.loadBitmap = function () {
            var bmp = _loadBitmap.apply(this, arguments);
            if (bmp && bmp._loadingState === 'loaded' && building()) start(bmp);
            return bmp;
        };
        var _onLoad = Bitmap.prototype._onLoad;
        Bitmap.prototype._onLoad = function () {
            var r = _onLoad.apply(this, arguments);
            if (this._loadingState === 'loaded' && building()) start(this);
            return r;
        };

        // A fight's battler pictures are asked for by the sprites' first update, after
        // the scene has started, too late to be decoded first. While the fight is
        // built they are asked for here, the same way the sprites will, so that the
        // ones already loaded can be decoded and any others start loading.
        var loaded = function (bmp) { if (bmp && bmp._loadingState === 'loaded') start(bmp); };
        var prefetch = function (sc) {
            if (sc._fnhPrefetched || typeof Scene_Battle === 'undefined' || !(sc instanceof Scene_Battle)) return;
            sc._fnhPrefetched = true;
            try {
                $gameParty.battleMembers().forEach(function (a) {
                    if (a.battlerName()) loaded(ImageManager.loadSvActor(a.battlerName()));
                });
                $gameTroop.members().forEach(function (e) {
                    var n = e.battlerName(), hue = e.battlerHue();
                    if (n) loaded($gameSystem.isSideView() ? ImageManager.loadSvEnemy(n, hue) : ImageManager.loadEnemy(n, hue));
                });
            } catch (err) {}
        };

        var _isReady = Scene_Base.prototype.isReady;
        Scene_Base.prototype.isReady = function () {
            if (this === SceneManager._scene && building()) prefetch(this);
            var r = _isReady.apply(this, arguments);
            var now = performance.now();
            holding = false;
            if (r && pending > 0 && this !== startedScene && (!waitSince || now - waitSince < WAIT_MS)) {
                if (!waitSince) waitSince = now;
                if (!holdSince) holdSince = now;
                holding = true;
                return false;
            }
            if (holdSince) {
                stats.waits++;
                stats.waitMs += now - holdSince;
                holdSince = 0;
            }
            return r;
        };
        if (Graphics.updateLoading) {
            var _updateLoading = Graphics.updateLoading;
            Graphics.updateLoading = function () {
                if (holding) return;
                return _updateLoading.apply(this, arguments);
            };
        }

        // The upload state the decoded copy can stand in for, per WebGL context.
        var P = WebGLRenderingContext.prototype;
        var unpackOk = function (gl) {
            var u = gl._fnhUnpack;
            return !!u && u.premultiply && !u.flip && u.colorspace === BROWSER_DEFAULT;
        };
        var _pixelStorei = P.pixelStorei;
        P.pixelStorei = function (pname, param) {
            var u = this._fnhUnpack || (this._fnhUnpack = { premultiply: false, flip: false, colorspace: BROWSER_DEFAULT });
            if (pname === PREMULTIPLY) u.premultiply = !!param;
            else if (pname === FLIP_Y) u.flip = !!param;
            else if (pname === COLORSPACE) u.colorspace = param;
            return _pixelStorei.apply(this, arguments);
        };
        var take = function (img) {
            var e = ready.get(img);
            return e && e.src === img.src ? e : null;
        };
        var _texImage2D = P.texImage2D;
        P.texImage2D = function (target, level, internalformat, format, type, source) {
            if (arguments.length === 6 && source instanceof HTMLImageElement && internalformat === RGBA &&
                    format === RGBA && type === UNSIGNED_BYTE && unpackOk(this)) {
                var e = take(source);
                if (e) {
                    try { return _texImage2D.call(this, target, level, internalformat, format, type, e.bitmap); }
                    finally { drop(e, true); }
                }
            }
            return _texImage2D.apply(this, arguments);
        };
        var _texSubImage2D = P.texSubImage2D;
        P.texSubImage2D = function (target, level, x, y, format, type, source) {
            if (arguments.length === 7 && source instanceof HTMLImageElement &&
                    format === RGBA && type === UNSIGNED_BYTE && unpackOk(this)) {
                var e = take(source);
                if (e) {
                    try { return _texSubImage2D.call(this, target, level, x, y, format, type, e.bitmap); }
                    finally { drop(e, true); }
                }
            }
            return _texSubImage2D.apply(this, arguments);
        };

        setInterval(function () {
            var now = performance.now();
            while (live.length && now - live[0].at > KEEP_MS) drop(live[0], false);
            if (CFG.verbose || process.env.FNH_FRAMEPROF === '1') {
                var s = stats.made + ' decoded, ' + stats.used + ' used, ' + stats.unused + ' unused, ' + stats.failed + ' failed; ' +
                    stats.waits + ' scene starts waited ' + stats.waitMs.toFixed(0) + ' ms in all';
                if (s !== logged) { logged = s; log('pictures decoded in the background: ' + s); }
            }
        }, 1000);
        if (process.env.FNH_DECODE_DEBUG === '1') {
            window.__fnhDecode = { peek: function (img) { var e = take(img); return e && e.bitmap; },
                texImage2D: _texImage2D, texSubImage2D: _texSubImage2D };
        }
        log('big pictures decoded in the background while a scene is built');
    }

    function installWindowParts() {
        if (typeof Window !== 'function' || !Window.prototype._refreshBack || !Window.prototype._refreshFrame ||
                !Bitmap.prototype._createCanvas) return;
        var W = Window.prototype;
        var LIMIT = 4e6;                    // pixels kept, 16 MB
        var made = [], total = 0;           // most recently used last

        // While painting, canvases that live in ordinary memory: reading those back
        // is just a copy.
        var painting = false;
        var _createCanvas = Bitmap.prototype._createCanvas;
        Bitmap.prototype._createCanvas = function () {
            if (painting && !this.__canvas) {
                this.__canvas = document.createElement('canvas');
                this.__canvas.getContext('2d', { willReadFrequently: true });
            }
            return _createCanvas.apply(this, arguments);
        };

        var part = function (name, sprite, inset, tinted) {
            var paint = W[name];
            var stale = '_fnhStale' + name;
            W[name] = function () { this[stale] = true; };
            return function (win) {
                if (!win[stale]) return;
                win[stale] = false;
                var m = inset ? win._margin : 0, w = win._width - m * 2, h = win._height - m * 2;
                var skin = win._windowskin;
                if (!(w > 0 && h > 0 && skin && skin.isReady())) return paint.call(win);
                var key = name + w + ',' + h + ',' + m + (tinted ? ',' + win._colorTone.join() : '');
                for (var i = made.length - 1; i >= 0; i--) {
                    if (made[i].key === key && made[i].skin === skin) {
                        var hit = made.splice(i, 1)[0];
                        made.push(hit);
                        win[sprite].bitmap = hit.bitmap;
                        win[sprite].setFrame(0, 0, w, h);
                        win[sprite].move(m, m);
                        return;
                    }
                }
                painting = true;
                try { paint.call(win); } finally { painting = false; }
                made.push({ key: key, skin: skin, bitmap: win[sprite].bitmap, size: w * h });
                total += w * h;
                while (total > LIMIT && made.length > 1) total -= made.shift().size;
            };
        };
        var back = part('_refreshBack', '_windowBackSprite', true, true);
        var frame = part('_refreshFrame', '_windowFrameSprite', false, false);
        var _updateTransform = W.updateTransform;
        W.updateTransform = function () {
            // WindowLayer draws nothing of a window that is closed.
            if (this._openness > 0) {
                back(this);
                frame(this);
            }
            return _updateTransform.apply(this, arguments);
        };
        log('window backgrounds painted when first drawn, and shared');
    }

    // Olivia_MetaControls searches the *name* of a switch or variable for tags like
    // <Global> with two regular expressions, on every read and every write, thousands
    // of times a step. A name with no tag goes straight to the function the plugin
    // would have called; anything else goes to the plugin. Runs on window load, after
    // the plugin.
    function installMetaNames() {
        var M = typeof Olivia !== 'undefined' && Olivia.MetaControls;
        if (!M) return;
        var TAG = /<(?:Global|Global Meta|Local|Local Meta|Meta)>/i, done = 0;
        [[Game_Switches, 'switches', 'Game_Switches'], [Game_Variables, 'variables', 'Game_Variables']].forEach(function (t) {
            ['value', 'setValue'].forEach(function (fn) {
                var plugin = t[0].prototype[fn], inner = M['___' + t[2] + '_' + fn + '___'];
                // Only if it is the plugin's function that is on top.
                if (!inner || String(plugin).indexOf('Global Meta') < 0) return;
                var plain = [];     // id -> the name it had when it was found to have no tag
                t[0].prototype[fn] = function (id, value) {
                    var name = $dataSystem[t[1]][id];
                    if (typeof name === 'string') {
                        if (plain[id] !== name && !TAG.test(name)) plain[id] = name;
                        if (plain[id] === name) {
                            return arguments.length < 2 ? inner.call(this, id) : inner.call(this, id, value);
                        }
                    }
                    return plugin.apply(this, arguments);
                };
                done++;
            });
        });
        if (done) log('switch and variable names checked for meta tags once each');
    }

    //-------------------------------------------------------------------------
    // 6. Lighting
    //
    // TerraxLighting redraws its light mask on every logic step: it walks every event
    // on the map splitting notes to find the light sources (350 events and 26 lights on
    // map 3), allocates a new Sprite, fills an 866x630 canvas black and paints every
    // light into it, and the canvas goes to the GPU as a texture at the next render.
    // With two logic steps a frame the first mask is painted and thrown away unseen.
    //
    // Everything below leaves the frame the player sees as it was:
    //  - the canvas is painted only on the step the frame will show. The plugin's own
    //    state - light radius growth, tint fades, the day clock - still advances on
    //    every step, since only the five canvas calls are skipped;
    //  - the event walks see only the events whose note names a light, in the same
    //    slots of the same array. The plugin's map change block, which looks at every
    //    event, still gets the whole list, and so does any map whose note says
    //    daynight, where the plugin's loop does work for non-light events too;
    //  - the mask sprite is reused instead of allocated every step;
    //  - a mask that would come out the same as the last one is not painted and uploaded
    //    again (FNH_GPU_OPT). A light flickers in one frame of eight, at random: the dice
    //    are rolled here, and a frame with a flicker is always painted;
    //  - a mask that is white all over is neither painted nor drawn (FNH_GPU_OPT): it is
    //    multiplied with the picture and changes nothing. The bright later areas are lit by
    //    three lights of 2500 pixels each, screens full of gradient that add up to white,
    //    19 ms of a frame on map 27.
    //  - the lights are drawn in one pass of the graphics chip (lightPainter). On a canvas
    //    each light is a pass of its own and the result is copied into a texture: 12 ms of
    //    a frame on map 100, and slower still with the canvas painted by the processor.
    // FNH_LIGHT_GL=0 paints on the canvas, FNH_LIGHT_SCALE=1 in the plugin's resolution.
    //-------------------------------------------------------------------------
    // Paints a list of the light plugin's drawing calls into a texture. The plugin's own
    // functions run against a stand-in for the canvas that takes down rectangles and round
    // gradients; if they ask for anything else, paint() says no and the canvas is used.
    var lightPainter = (function () {
        var SIZE = 13, data = new Float32Array(SIZE * 6 * 64), count = 0, clear = null, fits = true;
        var tex = null, shader = null, buffer = null, vao = null, made = null;
        var named = { black: [0, 0, 0], white: [1, 1, 1] }, known = Object.create(null);
        var color = function (c) {
            if (named[c]) return named[c];
            if (known[c]) return known[c];
            var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
            return m ? (known[c] = [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255]) : null;
        };
        var pen = {
            globalCompositeOperation: '', fillStyle: null,
            save: function () {}, restore: function () {},
            createRadialGradient: function (x0, y0, r0, x1, y1, r1) {
                if (x0 !== x1 || y0 !== y1 || !(r0 >= 0) || !(r1 >= r0)) fits = false;
                return { x: x0, y: y0, from: r0, to: r1, stops: [], addColorStop: function (at, c) { this.stops.push([Number(at), color(c)]); } };
            },
            fillRect: function (x, y, w, h) {
                var g = this.fillStyle, flat = typeof g === 'string' ? color(g) : null;
                x = Number(x); y = Number(y); w = Number(w); h = Number(h);
                if (!fits || !(w >= 0) || !(h >= 0) || isNaN(x + y)) { fits = false; return; }
                if (!count && !clear) {
                    // First the whole canvas is filled.
                    if (flat && this.globalCompositeOperation === 'source-over' && x <= 0 && y <= 0 && x + w >= full[0] && y + h >= full[1]) clear = flat;
                    else fits = false;
                    return;
                }
                if (this.globalCompositeOperation !== 'lighter') { fits = false; return; }
                var first = flat, second = flat, at = 0, from = 1e6, inv = 1, cx = x, cy = y;
                if (!flat) {
                    var st = g && g.stops, last = st && st[st.length - 1];
                    if (!st || st.length < 2 || st.length > 3 || last[0] !== 1 || !last[1] || last[1][0] + last[1][1] + last[1][2] > 0 ||
                            st[0][0] !== 0 || !st[0][1] || (st.length === 3 && (!st[1][1] || !(st[1][0] >= 0 && st[1][0] < 1)))) { fits = false; return; }
                    if (g.from === g.to) return;    // draws nothing on a canvas
                    first = st[0][1];
                    second = st.length === 3 ? st[1][1] : first;
                    at = st.length === 3 ? st[1][0] : 0;
                    from = g.from; inv = 1 / (g.to - g.from); cx = g.x; cy = g.y;
                }
                if ((count + 1) * SIZE * 6 > data.length) { var more = new Float32Array(data.length * 2); more.set(data); data = more; }
                var k = count++ * SIZE * 6;
                for (var i = 0; i < 6; i++) {
                    var px = i === 1 || i === 2 || i === 4 ? x + w : x, py = i === 2 || i === 4 || i === 5 ? y + h : y;
                    data[k++] = px; data[k++] = py;
                    data[k++] = px - cx; data[k++] = py - cy;
                    data[k++] = from; data[k++] = inv; data[k++] = at;
                    data[k++] = first[0]; data[k++] = first[1]; data[k++] = first[2];
                    data[k++] = second[0]; data[k++] = second[1]; data[k++] = second[2];
                }
            }
        };
        ['beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'fill', 'stroke', 'drawImage', 'clearRect', 'translate', 'rotate', 'scale']
            .forEach(function (name) { pen[name] = function () { fits = false; }; });
        var full = [0, 0], sheet = null;

        var prepare = function (r, w, h) {
            if (made !== r.gl) {
                var gl = made = r.gl;
                tex = null;
                shader = new PIXI.Shader(gl, [
                    'precision highp float;',
                    'attribute vec2 aPlace;', 'attribute vec2 aFrom;', 'attribute vec3 aShape;', 'attribute vec3 aFirst;', 'attribute vec3 aSecond;',
                    'uniform vec2 size;',
                    'varying vec2 vFrom;', 'varying vec3 vShape;', 'varying vec3 vFirst;', 'varying vec3 vSecond;',
                    'void main(void) {',
                    '    gl_Position = vec4(aPlace * size - 1.0, 0.0, 1.0);',
                    '    vFrom = aFrom; vShape = aShape; vFirst = aFirst; vSecond = aSecond;',
                    '}'].join('\n'), [
                    'precision highp float;',
                    'varying vec2 vFrom;', 'varying vec3 vShape;', 'varying vec3 vFirst;', 'varying vec3 vSecond;',
                    'void main(void) {',
                    '    float t = (length(vFrom) - vShape.x) * vShape.y;',
                    '    vec3 c = t <= 0.0 ? vFirst : t < vShape.z ? mix(vFirst, vSecond, t / vShape.z) : vSecond * max(0.0, (1.0 - t) / (1.0 - vShape.z));',
                    '    gl_FragColor = vec4(c, 1.0);',
                    '}'].join('\n'));
                buffer = PIXI.glCore.GLBuffer.createVertexBuffer(gl, null, gl.STREAM_DRAW);
                vao = r.createVao();
                var at = 0;
                [['aPlace', 2], ['aFrom', 2], ['aShape', 3], ['aFirst', 3], ['aSecond', 3]].forEach(function (a) {
                    vao.addAttribute(buffer, shader.attributes[a[0]], gl.FLOAT, false, SIZE * 4, at * 4);
                    at += a[1];
                });
            }
            if (!tex || tex.width !== w || tex.height !== h) {
                if (tex) tex.destroy(true);
                tex = PIXI.RenderTexture.create(w, h, PIXI.SCALE_MODES.LINEAR, 1);
            }
        };

        return {
            owner: null,
            texture: function () { return tex; },
            // list: {draw, args, mode}, run through each(); w, h: the texture; scale: its size against the canvas
            paint: function (each, w, h, scale) {
                var r = Graphics._renderer;
                if (!r || !r.gl || !Graphics.isWebGL() || !PIXI.glCore || !PIXI.Shader || r.gl.isContextLost()) return null;
                full[0] = w / scale; full[1] = h / scale;
                // the canvas is rounded up to whole pixels
                full[0] = Math.floor(full[0] - 1 / scale + 1e-6); full[1] = Math.floor(full[1] - 1 / scale + 1e-6);
                if (!sheet) {
                    sheet = Object.create(Bitmap.prototype);
                    Object.defineProperty(sheet, '_context', { value: pen });
                    sheet._setDirty = function () {};
                }
                count = 0; clear = null; fits = true;
                each(sheet, pen);
                if (!fits || !clear) return null;
                prepare(r, w, h);
                r.setObjectRenderer(r.emptyRenderer);
                r.bindRenderTexture(tex);
                r._activeRenderTarget.clear([clear[0], clear[1], clear[2], 1]);
                if (count) {
                    r.bindShader(shader, false);
                    shader.uniforms.size = [2 * scale / w, 2 * scale / h];
                    r.state.setBlendMode(PIXI.BLEND_MODES.ADD);
                    r.bindVao(vao);
                    buffer.upload(data.subarray(0, count * SIZE * 6), 0);
                    vao.draw(r.gl.TRIANGLES, count * 6, 0);
                }
                return tex.baseTexture;
            }
        };
    })();

    function installLightmaskWork() {
        if (typeof Spriteset_Map === 'undefined' || !Spriteset_Map.prototype.createLightmask) return;
        var LIGHT_NOTES = Object.create(null);
        LIGHT_NOTES.light = LIGHT_NOTES.fire = LIGHT_NOTES.flashlight = LIGHT_NOTES.daynight = true;
        var DRAWS = ['fillRect', 'FillRect', 'FillCircle', 'radialgradientFillRect', 'radialgradientFillRect2'];
        var views = new WeakMap();   // $dataMap.events -> same length array, lights only
        var lastMapId;               // mirrors the plugin's private oldmap
        var protoDone = false, protoOk = false, inMask = false;

        // A light with an id (714 of the 1276 in this game) has its self switch D set
        // from the light's state on every step, and MV's setValue asks for a full map
        // refresh whether or not the value changed: on a map with registered lights,
        // that is a page condition check for every event on every step. Inside the
        // mask, a write that changes nothing is dropped. No plugin here adds page
        // conditions, and every vanilla condition asks for its own refresh when it
        // changes, so the refreshes dropped are ones that could not change a page.
        if (typeof Game_SelfSwitches !== 'undefined') {
            var _setSelfSwitch = Game_SelfSwitches.prototype.setValue;
            Game_SelfSwitches.prototype.setValue = function (key, value) {
                if (inMask && !!this._data[key] === !!value) { perf.lightWrites++; return; }
                return _setSelfSwitch.apply(this, arguments);
            };
        }

        var lightEvents = function () {
            var all = $dataMap.events;
            var hit = views.get(all);
            if (hit && hit.length === all.length) return hit.view;
            var view = null;
            if (String($dataMap.note).toLowerCase().search('daynight') < 0) {
                view = new Array(all.length);
                for (var i = 0; i < all.length; i++) {
                    var ev = all[i];
                    view[i] = ev && LIGHT_NOTES[String(ev.note).split(' ')[0].toLowerCase()] === true ? ev : null;
                }
            }
            views.set(all, { length: all.length, view: view });
            return view;
        };

        var patchProto = function (proto) {
            var _updateMask = proto._updateMask;
            proto._updateMask = function () {
                var mapId = $gameMap.mapId();
                var view = mapId === lastMapId && $dataMap && $dataMap.events ? lightEvents() : null;
                lastMapId = mapId;
                var all = view ? $dataMap.events : null;
                if (view) $dataMap.events = view;
                inMask = true;
                try {
                    var r = _updateMask.apply(this, arguments);
                    if (this._maskBitmap && this._maskBitmap._fnhPaint) this._maskBitmap._fnhPaint();
                    return r;
                } finally {
                    inMask = false;
                    if (view) $dataMap.events = all;
                }
            };
            var _update = proto.update;
            proto.update = function () {
                var t0 = performance.now();
                var r = _update.apply(this, arguments);
                perf.lightMs += performance.now() - t0;
                return r;
            };
            proto._addSprite = function (x1, y1, selectedbitmap) {
                var pool = this._fnhPool || (this._fnhPool = []);
                var sprite = pool.length ? pool.pop() : new Sprite(this.viewport);
                sprite.bitmap = selectedbitmap;
                sprite.opacity = 255;
                sprite.blendMode = 2;
                sprite.x = x1;
                sprite.y = y1;
                this._sprites.push(sprite);
                this.addChild(sprite);
                sprite.rotation = 0;
                sprite.ax = 0;
                sprite.ay = 0;
                if (this._fnhScale) sprite.scale.x = sprite.scale.y = this._fnhScale;
            };
            proto._removeSprite = function () {
                var sprite = this._sprites.pop();
                this.removeChild(sprite);
                if (sprite) (this._fnhPool || (this._fnhPool = [])).push(sprite);
            };
        };

        var prepareMask = function (lm) {
            var bmp = lm._maskBitmap;
            if (!bmp) return;
            var s = CFG.lightScale;
            if (s > 0 && s < 0.99) {
                // A smaller canvas with the plugin's coordinates scaled onto it, shown
                // stretched back with linear filtering.
                var small = new Bitmap(Math.ceil(bmp.width * s), Math.ceil(bmp.height * s));
                small.smooth = true;
                small.context.scale(s, s);
                lm._maskBitmap = bmp = small;
                lm._fnhScale = 1 / s;
            }
            var draws = {};
            DRAWS.forEach(function (name) {
                var draw = draws[name] = bmp[name];
                if (typeof draw !== 'function') return;
                bmp[name] = function () {
                    if (!drawThisStep) { perf.lightSkipped++; return; }
                    if (!CFG.gpuOpt || !inMask) { last = null; return draw.apply(this, arguments); }
                    var args = Array.prototype.slice.call(arguments), flickers = false;
                    if (name === 'radialgradientFillRect' && args[6] == true) {
                        flickers = Math.random() * 8 < 1;
                        if (!flickers) args[6] = false;
                    }
                    // The flashlight's density is not among its arguments; one more does no harm.
                    if (name === 'radialgradientFillRect2') args.push($gameVariables.valueFlashlightDensity && $gameVariables.valueFlashlightDensity());
                    calls.push({ draw: draw, args: args, flickers: flickers, mode: this._context.globalCompositeOperation });
                };
            });
            var calls = [], last = null, canvasBase = null;
            // With the lights from lightPainter there is nothing to upload from the canvas.
            bmp.checkDirty = function () {
                if (this.__baseTexture && this.__baseTexture._glRenderTargets) this._dirty = false;
                else Bitmap.prototype.checkDirty.call(this);
            };
            var same = function (a, b) {
                if (!b || a.length !== b.length) return false;
                for (var i = 0; i < a.length; i++) {
                    var p = a[i], q = b[i];
                    if (p.flickers || q.flickers || p.draw !== q.draw || p.mode !== q.mode || p.args.length !== q.args.length) return false;
                    for (var k = 0; k < p.args.length; k++) if (p.args[k] !== q.args[k]) return false;
                }
                return true;
            };
            // The lights are added up from black. One light falls from its colour at r1 to
            // black at r2 (or is brighter than that), so over the whole canvas a sum of them
            // is lowest in one of the corners. Lights that do not reach all of the canvas
            // are not counted, nor is anything else that only adds.
            var isWhite = function (list) {
                if (list.length < 2 || list[0].mode !== 'source-over') return false;
                var full = lm._fnhScale || 1, w = bmp.width * full, h = bmp.height * full, sum = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], n = 0;
                var g = $gameVariables, less = 8, darker = 6;
                if (g.valueFireRadiusSave) less = Math.max(less, Number(g.valueFireRadiusSave()) + 1 || 0);
                if (g.valueFireColorshiftSave) darker = Math.max(darker, Number(g.valueFireColorshiftSave()) / 2 + 1 || 0);
                for (var i = 1; i < list.length; i++) {
                    var c = list[i], a = c.args;
                    if (c.mode !== 'lighter') return false;
                    if (c.draw !== draws.radialgradientFillRect || Number(a[8] || 0) !== 0 || a[5] !== 'black') continue;
                    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(a[4]);
                    var r1 = Number(a[2]), r2 = Number(a[3]) - (c.flickers ? less : 0);
                    if (!m || !(r2 > r1)) continue;
                    var part = [], reaches = true;
                    for (var k = 0; k < 4 && reaches; k++) {
                        var dx = (k & 1 ? w : 0) - a[0], dy = (k & 2 ? h : 0) - a[1];
                        var share = 1 - Math.max(0, Math.sqrt(dx * dx + dy * dy) - r1) / (r2 - r1);
                        if (!(share > 0)) reaches = false;
                        for (var j = 0; j < 3; j++) {
                            part.push((parseInt(m[j + 1], 16) - (c.flickers && j === 1 ? darker : 0)) * Math.min(1, share));
                        }
                    }
                    if (!reaches) continue;
                    n++;
                    for (j = 0; j < 12; j++) sum[j] += part[j];
                }
                // Each light is rounded to whole steps of colour.
                for (i = 0; i < 12; i++) if (!(sum[i] >= 255 + 2 * n)) return false;
                return n > 0;
            };
            bmp._fnhPaint = function () {
                if (!calls.length) return;
                var list = calls, random = Math.random;
                calls = [];
                if (isWhite(list)) { last = null; lm.renderable = false; perf.lightSame++; return; }
                lm.renderable = true;
                if (bmp.__baseTexture !== canvasBase && lightPainter.owner !== lm) last = null;
                if (same(list, last)) { perf.lightSame++; return; }
                last = null;
                var each = function (bitmap, ctx) {
                    var mode = ctx.globalCompositeOperation;
                    try {
                        for (var i = 0; i < list.length; i++) {
                            ctx.globalCompositeOperation = list[i].mode;
                            // The plugin rolls the dice itself: its first throw is made to hit.
                            if (list[i].flickers) Math.random = function () { Math.random = random; return 0; };
                            list[i].draw.apply(bitmap, list[i].args);
                        }
                    } finally {
                        Math.random = random;
                        ctx.globalCompositeOperation = mode;
                    }
                };
                if (!canvasBase) canvasBase = bmp._baseTexture;
                var base = CFG.lightGl ? lightPainter.paint(each, bmp.width, bmp.height, 1 / (lm._fnhScale || 1)) : null;
                if (base) {
                    lightPainter.owner = lm;
                    bmp._dirty = false;
                } else {
                    if (lightPainter.owner === lm) lightPainter.owner = null;
                    each(this, this._context);
                    base = canvasBase;
                }
                if (bmp.__baseTexture !== base) {
                    bmp.__baseTexture = base;
                    lm._sprites.forEach(function (sprite) { sprite._refresh(); });
                }
                last = list;
            };
        };

        var _createLightmask = Spriteset_Map.prototype.createLightmask;
        Spriteset_Map.prototype.createLightmask = function () {
            var r = _createLightmask.apply(this, arguments);
            var lm = this._lightmask;
            if (lm) {
                if (!protoDone) {
                    protoDone = true;
                    var proto = Object.getPrototypeOf(lm);
                    if (proto._updateMask && proto._addSprite && proto._removeSprite && proto.update &&
                            proto._updateMask.toString().indexOf('$dataMap.events') !== -1) {
                        patchProto(proto);
                        protoOk = true;
                        log('light mask: drawn once per frame, light events indexed, sprite reused' +
                            (CFG.lightScale > 0 && CFG.lightScale < 0.99 ? ', at ' + CFG.lightScale + ' resolution' : ''));
                    } else {
                        log('light mask: TerraxLighting is not the version this was written for, left alone');
                    }
                }
                // Each map scene builds a new Lightmask and with it a new canvas.
                if (protoOk) prepareMask(lm);
            }
            return r;
        };
    }

    //-------------------------------------------------------------------------
    // 7. Text in battles and menus
    //
    // A profile of five fights on the handheld spent 60% of the battle's logic step
    // drawing and measuring text. Three parts of that redo work whose answer cannot
    // have changed, and are done once here:
    //  - Bitmap.measureTextWidth sets the canvas font, which Chromium parses again,
    //    and shapes the string, on every call. YEP_BattleEngineCore's enemy select
    //    windows measure their enemy's name every frame, and the status window
    //    measures 'HP', '/' and the maximum for every gauge it draws. A width is kept
    //    per font string and text once the game's font has loaded; the font string is
    //    the one the call itself would set, YEP_MessageCore's bold included.
    //  - Window_Base.textColor reads one pixel of the window skin back from its
    //    canvas for every colour asked for, several per line of text. The skin is a
    //    picture from the game's files that nothing here draws into, so each pixel is
    //    read once per skin.
    //  - In this game the enemy select windows show neither the name nor the select
    //    box (Show Enemy Name and Show Select Box are false), so their contents are
    //    blank and stay blank. YEP's updateBattlerName asks for a refresh on every
    //    frame (an if without braces), and the refresh clears the blank canvas again,
    //    which also marks it for a fresh upload to the GPU. Each canvas is cleared once.
    //-------------------------------------------------------------------------
    function installTextWork() {
        var done = [];
        if (typeof Bitmap !== 'undefined' && Bitmap.prototype.measureTextWidth && Bitmap.prototype._makeFontNameText) {
            var _measure = Bitmap.prototype.measureTextWidth;
            var widths = new Map(), fontReady = false;
            // Widths taken with a stand-in font while the game's own is still loading
            // are never kept, and a font that starts loading later empties the store.
            if (document.fonts && document.fonts.addEventListener) {
                document.fonts.addEventListener('loading', function () { fontReady = false; widths.clear(); });
            }
            Bitmap.prototype.measureTextWidth = function (text) {
                if (!fontReady) {
                    fontReady = typeof Graphics !== 'undefined' && Graphics.isFontLoaded &&
                        Graphics.isFontLoaded('GameFont') && (!document.fonts || document.fonts.status === 'loaded');
                    if (!fontReady) return _measure.call(this, text);
                }
                var key = this._makeFontNameText() + '\n' + text;
                var w = widths.get(key);
                if (w === undefined) {
                    w = _measure.call(this, text);
                    if (widths.size >= 5000) widths.clear();
                    widths.set(key, w);
                }
                return w;
            };
            done.push('text widths measured once');
        }
        if (CFG.textCopies && done.length && typeof document.createElement('canvas').getContext('2d')
                .measureText('x').actualBoundingBoxLeft === 'number') {
            if (installTextCopies(function () { return fontReady; })) done.push('letters and labels copied, not redrawn');
        }
        if (typeof Window_Base !== 'undefined' &&
                String(Window_Base.prototype.textColor).indexOf('windowskin.getPixel(px, py)') !== -1) {
            var _textColor = Window_Base.prototype.textColor;
            var colors = new WeakMap();     // skin bitmap -> Map('px,py' -> '#rrggbb')
            Window_Base.prototype.textColor = function (n) {
                var skin = this.windowskin;
                if (!skin || skin._loadingState !== 'loaded') return _textColor.call(this, n);
                var px = 96 + (n % 8) * 12 + 6;
                var py = 144 + Math.floor(n / 8) * 12 + 6;
                var map = colors.get(skin);
                if (!map) colors.set(skin, map = new Map());
                var key = px + ',' + py, c = map.get(key);
                if (c === undefined) {
                    c = skin.getPixel(px, py);
                    map.set(key, c);
                }
                return c;
            };
            done.push('window colours read once');
        }
        if (typeof Window_EnemyVisualSelect !== 'undefined') {
            var V = Window_EnemyVisualSelect.prototype, _yepRefresh = V.refresh, _updateRefresh = V.updateRefresh;
            var src = String(_yepRefresh);
            if (_updateRefresh && src.indexOf('if (!this._showEnemyName) return;') !== -1 &&
                    src.indexOf('this.contents.clear();') < src.indexOf('if (!this._showEnemyName) return;')) {
                V.updateRefresh = function () {
                    if (this._requestRefresh && !this._showEnemyName && this.refresh === _yepRefresh) {
                        // All the refresh would do is clear a canvas cleared already.
                        if (this._fnhBlank === this.contents) return;
                        this._fnhBlank = this.contents;
                    }
                    return _updateRefresh.apply(this, arguments);
                };
                done.push('blank enemy select windows cleared once');
            }
        }
        if (done.length) log(done.join(', '));
    }

    //-------------------------------------------------------------------------
    // 10. Drawing nothing for nothing
    //
    // The R36S's graphics chip has one core, and at 30 frames a second it was over 90%
    // busy: about 30 ms for every picture. Half of that in fights, a third on maps, went
    // into passes over the whole screen that leave the picture as it is. Left out here:
    //
    // - The screen tint. MV draws the map or the fight into a texture and from there
    //   through a colour filter to the screen, with no tint set as well.
    // - The windows' own texture when no window is open. With windows open it covers only
    //   the rows they are in.
    // - The distant background (parallax) of maps that have none, and the black sheet
    //   under the map: the screen is cleared to black anyway.
    // - In fights, what lies behind a background picture without transparency: the
    //   snapshot of the map, the first background picture and the black sheet.
    //
    // Without the detour through a texture, thin wrong lines showed up at the edges of
    // some tiles. They were there before, in other places: PIXI asks for 16-bit numbers in
    // its pixel shaders, and on this chip those cannot tell two neighbouring pixels of a
    // 2048x2048 tile texture apart. PC graphics cards use 32 bits whatever is asked for.
    // - The effects of the later areas (FNH_FILTERS): blurred corners, stronger colours and
    //   split colours are drawn in one pass instead of three, see mergeEffects.
    // FNH_GPU_OPT=0 turns this off.
    //-------------------------------------------------------------------------
    // Three of the game's effects follow each other on the same layer, and each copies the
    // whole screen once more. The colour split reads the picture in four places a fraction
    // of a pixel apart; the colour change is a sum on each pixel, so it can be done on those
    // four; and the blur changes only the corners, where the four places are blurred at once.
    // The game's blur reads up to 32 places for each pixel however short the smear is, and
    // was the most expensive of all (45 ms on the dream maps): here it is one read for every
    // 3.5 pixels of smear, at least four. Its grain falls a little differently for that;
    // everything else is the same sum.
    function mergeEffects() {
        var fm = Graphics._renderer && Graphics._renderer.filterManager, F = PIXI.filters;
        var proto = fm && Object.getPrototypeOf(fm);
        if (!proto || !proto.pushFilter || !F || !F.ZoomBlurFilter || !F.AdjustmentFilter || !F.RGBSplitFilter) return;
        // Few sums per pixel count more than few reads on this chip: places and constants are
        // worked out once a picture, and colours use 16-bit numbers.
        var VERTEX = [
            'attribute vec2 aVertexPosition;',
            'attribute vec2 aTextureCoord;',
            'uniform mat3 projectionMatrix;',
            'uniform vec2 red;',
            'uniform vec2 green;',
            'uniform vec2 blue;',
            'varying vec2 vRed;',
            'varying vec2 vGreen;',
            'varying vec2 vBlue;',
            'varying vec2 vPlace;',
            'void main(void) {',
            '    gl_Position = vec4((projectionMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);',
            '    vPlace = aTextureCoord;',
            '    vRed = aTextureCoord + red;',
            '    vGreen = aTextureCoord + green;',
            '    vBlue = aTextureCoord + blue;',
            '}'].join('\n');
        var SRC = [
            'varying vec2 vRed;',
            'varying vec2 vGreen;',
            'varying vec2 vBlue;',
            'varying vec2 vPlace;',
            'uniform sampler2D uSampler;',
            'uniform vec2 blurCenter;',
            'uniform vec4 blurAt;',       // begins (squared), begins, 1 / width of the edge, height / width
            'uniform vec2 blurBy;',       // strength, places to read for a smear of 1
            'uniform vec3 mixing;',
            'uniform vec3 colors;',
            // one colour of a pixel: some of the grey, some of the colour, contrast
            'mediump float one(mediump vec4 c, mediump float own) {',
            '    mediump vec3 m = mixing;',
            '    return m.x * c.a + m.y * dot(vec3(.2125, .7154, .0721), c.rgb) + m.z * own;',
            '}',
            'void main(void) {',
            '    mediump vec4 cr, cg, cb;',
            '    mediump float solid;',    // the split leaves the transparency where it was
            '    vec2 dir = blurCenter - vPlace;',
            '    vec2 even = vec2(dir.x, dir.y * blurAt.w);',
            '    float far = dot(even, even);',
            '    if (far <= blurAt.x) {',
            '        cg = texture2D(uSampler, vGreen);',
            '#ifdef SPLIT',
            '        cr = texture2D(uSampler, vRed);',
            '        cb = texture2D(uSampler, vBlue);',
            '        solid = texture2D(uSampler, vPlace).a;',
            '#else',
            '        cr = cg; cb = cg; solid = cg.a;',
            '#endif',
            '    } else {',
            '        far = sqrt(far);',
            '        float share = min(1.0, (far - blurAt.y) * blurAt.z);',
            '        float reads = min(floor(32.0 * share) + 2.0, 32.0), reach = reads / 32.0;',
            '        float some = min(reads, max(4.0, ceil(far * share * reach * blurBy.y)));',
            '        float part = reach / some;',
            '        float at = part * fract(sin(mod(dot(vPlace, vec2(12.9898, 78.233)), 3.14159)) * 43758.5453);',
            '        dir *= blurBy.x * share;',
            '        vec2 go = dir * part, off = dir * at;',
            '        mediump float total = 0.0;',
            '        cr = vec4(0.0); cg = vec4(0.0); cb = vec4(0.0);',
            '        for (int t = 0; t < 32; t++) {',
            '            mediump float weight = at - at * at;',
            '            cg += texture2D(uSampler, vGreen + off) * weight;',
            '#ifdef SPLIT',
            '            cr += texture2D(uSampler, vRed + off) * weight;',
            '            cb += texture2D(uSampler, vBlue + off) * weight;',
            '#endif',
            '            total += weight;',
            '            some -= 1.0;',
            '            if (some < 0.5) break;',
            '            off += go;',
            '            at += part;',
            '        }',
            '        total = 1.0 / total;',
            '        cg *= total;',
            '#ifdef SPLIT',
            '        cr *= total; cb *= total;',
            '        solid = (cr.a + cg.a + cb.a) / 3.0;',
            '#else',
            '        cr = cg; cb = cg; solid = cg.a;',
            '#endif',
            '    }',
            '    gl_FragColor = vec4(vec3(one(cr, cr.r), one(cg, cg.g), one(cb, cb.b)) * colors, solid);',
            '}'].join('\n');
        var ZERO = [0, 0], made = { split: [], plain: [] }, used = { split: 0, plain: 0 }, frame = -1;
        var usual = function (f) { return f.blendMode === 0 && f.resolution === 1; };
        var isBlur = function (f) { return f instanceof F.ZoomBlurFilter && usual(f) && f.radius < 0 && f.innerRadius > 0; };
        var isColor = function (f) { return f instanceof F.AdjustmentFilter && usual(f) && f.gamma === 1 && f.alpha === 1; };
        var isSplit = function (f) { return f instanceof F.RGBSplitFilter && usual(f); };
        var one = function (blur, color, split) {
            if (frame !== Graphics._renderer.textureGC.count) { frame = Graphics._renderer.textureGC.count; used.split = used.plain = 0; }
            var kind = split ? 'split' : 'plain', first = blur || color || split;
            var m = made[kind][used[kind]];
            if (!m) m = made[kind][used[kind]] = new PIXI.Filter(VERTEX, (split ? '#define SPLIT\n' : '') + SRC);
            used[kind]++;
            // PIXI goes by the first filter of a layer for these.
            m.autoFit = first.autoFit;
            m.padding = first.padding;
            m.apply = function (manager, input, output, clear) {
                var u = this.uniforms, w = input.size.width, h = input.size.height;
                var part = function (v) { return [v[0] / w, v[1] / h]; };
                var from = blur ? blur.innerRadius * 0.85 / w : 0, edge = blur ? blur.innerRadius * 0.3 / w : 1;
                // The blur begins where the game's would read more than one place.
                var begins = from + edge / 32;
                u.blurCenter = blur ? part(blur.center) : ZERO;
                u.blurAt = [blur ? begins * begins : 1e9, from, 1 / edge, h / w];
                u.blurBy = blur ? [blur.strength, blur.strength * w / 3.5] : ZERO;
                var sat = color ? color.saturation : 1, con = color ? color.contrast : 1, bri = color ? color.brightness : 1;
                u.mixing = [0.5 * (1 - con), con * (1 - sat), con * sat];
                u.colors = color ? [color.red * bri, color.green * bri, color.blue * bri] : [1, 1, 1];
                u.red = split ? part(split.red) : ZERO;
                u.green = split ? part(split.green) : ZERO;
                u.blue = split ? part(split.blue) : ZERO;
                manager.applyFilter(this, input, output, clear);
            };
            return m;
        };
        var merge = function (filters) {
            var out = [];
            for (var i = 0; i < filters.length;) {
                var k = i, blur = null, color = null, split = null;
                if (isBlur(filters[k])) blur = filters[k++];
                if (k < filters.length && isColor(filters[k])) color = filters[k++];
                if (k < filters.length && isSplit(filters[k])) split = filters[k++];
                if (k - i > 1 || blur) { out.push(one(blur, color, split)); i = k; } else out.push(filters[i++]);
            }
            return out;
        };
        var _pushFilter = proto.pushFilter;
        proto.pushFilter = function (target, filters) {
            var list = merge(filters);
            return _pushFilter.call(this, target, list);
        };
        log('screen effects drawn in one pass');
    }

    function installFewerPasses() {
        if (typeof Spriteset_Base === 'undefined' || typeof WindowLayer === 'undefined' ||
                !WindowLayer.prototype.renderWebGL || !WindowLayer.prototype._maskWindow) return;

        if (PIXI.settings && PIXI.settings.PRECISION_FRAGMENT === 'mediump') PIXI.settings.PRECISION_FRAGMENT = 'highp';

        var clearsToBlack = function () {
            var r = Graphics._renderer, c = r && r._backgroundColorRgba;
            return !!c && r.clearBeforeRender && r.resolution === 1 && !c[0] && !c[1] && !c[2] && c[3] === 1;
        };
        var neutral = function (s) {
            var t = s._tone;
            return !!t && !t[0] && !t[1] && !t[2] && !t[3];
        };
        var tone = function (s) {
            if (!s._toneFilter) return;
            s._toneFilter.enabled = !neutral(s);
            // The game's own effects on this layer need the black under it.
            var effects = s._baseSprite && s._baseSprite.filters;
            var plain = !effects || effects.every(function (f) { return f === s._toneFilter || !f.enabled; });
            if (s._blackScreen) s._blackScreen.renderable = !(neutral(s) && plain && clearsToBlack());
        };
        var _update = Spriteset_Base.prototype.update, merged = CFG.filters < 1;
        Spriteset_Base.prototype.update = function () {
            var r = _update.apply(this, arguments);
            if (!merged && Graphics.isWebGL()) { merged = true; mergeEffects(); }
            tone(this);
            return r;
        };

        // Snapshots (behind menus and fights) are drawn into an empty, transparent texture:
        // those get everything, as in MV.
        var _snap = Bitmap.snap;
        Bitmap.snap = function (stage) {
            var s = stage && stage._spriteset;
            if (!s || !s._toneFilter) return _snap.apply(this, arguments);
            var parts = [s._blackScreen, s._parallax, s._backgroundSprite, s._back1Sprite].filter(Boolean);
            var were = parts.map(function (o) { return o.renderable; }), on = s._toneFilter.enabled;
            parts.forEach(function (o) { o.renderable = true; });
            s._toneFilter.enabled = true;
            try { return _snap.apply(this, arguments); } finally {
                parts.forEach(function (o, i) { o.renderable = were[i]; });
                s._toneFilter.enabled = on;
            }
        };

        if (typeof Spriteset_Map !== 'undefined' && Spriteset_Map.prototype.updateParallax) {
            var _updateParallax = Spriteset_Map.prototype.updateParallax;
            Spriteset_Map.prototype.updateParallax = function () {
                var r = _updateParallax.apply(this, arguments);
                if (this._parallax) this._parallax.renderable = this._parallaxName !== '';
                return r;
            };
        }

        // A PNG without an alpha channel and without a transparent colour hides all that is
        // under it. Its header says so.
        var solid = new Map();
        var isSolid = function (url) {
            if (!url) return false;
            if (!solid.has(url)) {
                solid.set(url, false);
                try {
                    var file = require('path').join(process.cwd(), 'www', decodeURIComponent(url));
                    fs.readFile(file, function (err, d) {
                        if (err || d.length < 33 || d.readUInt32BE(0) !== 0x89504e47) return;
                        var type = d[25], end = d.indexOf('IDAT');
                        solid.set(url, (type === 0 || type === 2) && end > 0 && d.subarray(0, end).indexOf('tRNS') < 0);
                    });
                } catch (e) {}
            }
            return solid.get(url);
        };
        if (typeof Spriteset_Battle !== 'undefined') {
            var _updateBattle = Spriteset_Battle.prototype.update;
            Spriteset_Battle.prototype.update = function () {
                var r = _updateBattle.apply(this, arguments);
                var back = this._back2Sprite, first = this._back1Sprite, field = this._battleField, base = this._baseSprite;
                if (!back || !first || !field || !this._backgroundSprite) return r;
                var b = back.bitmap;
                var plain = function (o) { return o.visible && o.alpha === 1 && o.scale.x === 1 && o.scale.y === 1 && !o.rotation; };
                var x = this.x + base.x + field.x + back.x, y = this.y + base.y + field.y + back.y;
                var covers = !!b && isSolid(b._url) && b.isReady() && !b.isError() && b.width > 1 &&
                    plain(this) && plain(base) && plain(field) && plain(back) && back.blendMode === 0 &&
                    back.parent === field && first.parent === field && field.parent === base &&
                    field.children.indexOf(first) < field.children.indexOf(back) &&
                    x <= 0 && y <= 0 && x + back.width >= Graphics.width && y + back.height >= Graphics.height;
                this._backgroundSprite.renderable = first.renderable = !covers;
                if (covers && this._blackScreen) this._blackScreen.renderable = false;   // hidden by a solid picture
                return r;
            };
        }

        var _renderWebGL = WindowLayer.prototype.renderWebGL;
        var rows = new PIXI.Rectangle();
        WindowLayer.prototype.renderWebGL = function (renderer) {
            var list = this.children, top = Infinity, bottom = -Infinity, i, c;
            if (!this.visible || !this.renderable || !list.length) return;
            for (i = 0; i < list.length; i++) {
                c = list[i];
                if (!c._isWindow || !c.visible || !(c.openness > 0)) continue;
                var b = c.getBounds(true);
                top = Math.min(top, this.y + c.y, b.y);
                bottom = Math.max(bottom, this.y + c.y + c.height, b.y + b.height);
            }
            if (top > bottom) {
                renderer.flush();
                renderer.maskManager.popScissorMask();
                for (i = 0; i < list.length; i++) if (!list[i]._isWindow) list[i].renderWebGL(renderer);
                return;
            }
            // MV sets filterArea to the layer's own size first thing: that size is lent out.
            var y = this.y, h = this._height;
            top = Math.max(y, Math.floor(top) - 1);
            bottom = Math.min(y + h, Math.ceil(bottom) + 1);
            if (!(bottom > top) || this.filterArea.copy !== PIXI.Rectangle.prototype.copy) return _renderWebGL.apply(this, arguments);
            rows.x = this.x; rows.y = top; rows.width = this._width; rows.height = bottom - top;
            this.filterArea.copy = function () { return PIXI.Rectangle.prototype.copy.call(this, rows); };
            try { return _renderWebGL.apply(this, arguments); } finally { delete this.filterArea.copy; }
        };
        log('full-screen passes that change nothing are left out');
    }

    //-------------------------------------------------------------------------
    // 9. A crash in the game itself
    //
    // HIME_EndPhaseTriggers lets a fight's scripts run on after the whole party has died,
    // before the defeat. If one of them then makes an enemy use a skill on a random target
    // (the yellow mage's ritual), there is nobody to pick: MV empties the action, starts it
    // all the same, and the game stops with "Cannot read properties of null (reading
    // 'scope')". An action emptied that way is not started here. The script goes on and
    // the fight ends in defeat. FNH_CRASH_FIX=0 turns this off.
    //-------------------------------------------------------------------------
    function installForcedActionFix() {
        if (typeof BattleManager === 'undefined' || !BattleManager.forceAction) return;
        var _forceAction = BattleManager.forceAction;
        BattleManager.forceAction = function (battler) {
            var action = battler && battler.currentAction();
            if (action && !action.item()) {
                battler.clearActions();
                log('fight script: a forced action without a target left out');
                return;
            }
            return _forceAction.apply(this, arguments);
        };
    }

    //-------------------------------------------------------------------------
    // 8. The game's extra keys on the handheld's buttons
    //
    // The game wants more keys than a pad's usual four: T lights a torch, Shift held
    // while choosing heads or tails spends a lucky coin (and shoots the bow, backstabs
    // and dashes), and C is the phase step skill. fearandhunger.gptk sends the keys;
    // this decides what the two buttons with no key of their own mean:
    //  - X sends Backspace, which only the name entry screen used. On the map it
    //    lights a torch, once per press. At a coin toss it takes the highlighted side
    //    and holds Shift for the few steps the event needs to see it, so the lucky
    //    coin takes one button instead of two held together.
    //  - R2 sends End, which stands in for C. C itself would type a letter on the
    //    name entry screen.
    // Quick taps are also no longer lost in slow frames.
    // The rules stay the game's own: the same common events run, and they check for
    // the torch, the coin and the skill themselves. Texts that name a key name the
    // button instead.
    //-------------------------------------------------------------------------
    function installButtons() {
        if (typeof Input === 'undefined' || typeof Scene_Map === 'undefined' ||
                typeof Window_ChoiceList === 'undefined') return;
        var TORCH = 5, LUCKY_COIN = 201, HOLD_STEPS = 10, END = 35;
        var list = typeof Yanfly !== 'undefined' && Yanfly.Param && Yanfly.Param.BCEList || {};

        if (Scene_Map.prototype.updateButtonEvents && list.t > 0) {
            var _buttonEvents = Scene_Map.prototype.updateButtonEvents;
            Scene_Map.prototype.updateButtonEvents = function () {
                if (Input.isTriggered('backspace')) {
                    if ($gameParty.hasItem($dataItems[TORCH])) $gameTemp.reserveCommonEvent(list.t);
                    else SoundManager.playBuzzer();
                    return;
                }
                return _buttonEvents.apply(this, arguments);
            };
        }

        // A key counts as pressed only if a logic step finds it down, so a tap that
        // began and ended inside one slow frame was lost. Its release now waits until
        // one step has seen the press.
        var held = 0, late = [];
        var _keyUp = Input._onKeyUp;
        Input._onKeyUp = function (event) {
            var key = this.keyMapper[event.keyCode];
            if (key && this._currentState[key] && !this._previousState[key]) late.push(key);
            else _keyUp.apply(this, arguments);
        };
        var _update = Input.update;
        Input.update = function () {
            if (held > 0 && --held === 0) this._currentState.shift = false;
            var r = _update.apply(this, arguments);
            while (late.length) this._currentState[late.pop()] = false;
            return r;
        };
        var isCoinToss = function () {
            var c = $gameMessage.choices();
            return c.length === 2 && /^\s*heads\s*$/i.test(c[0]) && /^\s*tails\s*$/i.test(c[1]);
        };
        var _handling = Window_ChoiceList.prototype.processHandling;
        Window_ChoiceList.prototype.processHandling = function () {
            if (this.isOpenAndActive() && Input.isTriggered('backspace') && isCoinToss()) {
                if ($gameParty.hasItem($dataItems[LUCKY_COIN])) {
                    Input._currentState.shift = true;
                    held = HOLD_STEPS;
                    this.processOk();
                } else {
                    SoundManager.playBuzzer();
                }
                return;
            }
            return _handling.apply(this, arguments);
        };

        if (list.c > 0) {
            document.addEventListener('keydown', function (e) {
                if (e.keyCode === END) Input._currentState.c = true;
            });
            document.addEventListener('keyup', function (e) {
                if (e.keyCode !== END) return;
                if (Input._currentState.c && !Input._previousState.c) late.push('c');
                else Input._currentState.c = false;
            });
        }

        // [SHIFT] and [C] are the only keys the game's texts name.
        var name = function (text) {
            return text.indexOf('[') < 0 ? text : text.replace(/\[SHIFT\]/g, '[L2]').replace(/\[C\]/g, '[R2]');
        };
        var _onLoad = DataManager.onLoad;
        DataManager.onLoad = function (object) {
            var r = _onLoad.apply(this, arguments);
            if (object && (object === $dataItems || object === $dataWeapons || object === $dataSkills)) {
                object.forEach(function (o) { if (o && o.description) o.description = name(o.description); });
            }
            return r;
        };
        var _add = Game_Message.prototype.add;
        Game_Message.prototype.add = function (text) {
            return _add.call(this, typeof text === 'string' ? name(text) : text);
        };
        log('buttons: X lights a torch and spends the lucky coin, L2 is Shift, R2 is C');
    }

    //-------------------------------------------------------------------------
    // 7a. Letters and labels
    //
    // Item descriptions and messages are drawn one character at a time, and every
    // character costs about 0.8 ms on this CPU: the font string is parsed, the letter
    // shaped twice and its outline stroked. One item's description took 80 ms, on
    // every move of the cursor, and scrolling a list redrew two dozen names.
    // Letters, and short texts drawn a second time, are kept on shared sheets and
    // copied from there. A sheet holds the outline with the fill over it, and laying
    // that on the window is the same sum as drawing one after the other. Chromium
    // places letters on quarters of a pixel across and whole pixels down, so four
    // copies of a letter cover every position, checked pixel for pixel. Copies are made between frames, two at
    // a time: a text that has none yet is drawn as before, and never waits for one.
    // Text that would be squeezed to fit, or is half transparent, goes the usual way.
    //-------------------------------------------------------------------------
    function installTextCopies(fontReady) {
        var P = Bitmap.prototype;
        if (String(P._drawTextOutline).indexOf('context.strokeText(text, tx, ty, maxWidth);') === -1 ||
                String(P._drawTextBody).indexOf('context.fillText(text, tx, ty, maxWidth);') === -1) return false;
        var LONGEST = 40, SHEET_W = 512, SHEET_H = 256, MAX_SHEETS = 16;    // 8 MB
        var copies = new Map(), queue = [], timer = 0;
        var seen = new Map();       // key -> true once its copy is queued
        var sheets = 0, sheet = null, penX = 0, penY = 0, rowH = 0;
        var forget = function () { copies.clear(); seen.clear(); queue.length = 0; sheets = 0; sheet = null; };
        if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loading', forget);
        var probe = document.createElement('canvas').getContext('2d');

        var make = function (job) {
            probe.font = job.font;
            var m = probe.measureText(job.text), pad = Math.ceil(job.outlineWidth / 2) + 2;
            var left = Math.ceil(Math.max(m.actualBoundingBoxLeft, 0)) + pad;
            var top = Math.ceil(Math.max(m.actualBoundingBoxAscent, 0)) + pad;
            var w = left + Math.ceil(Math.max(m.actualBoundingBoxRight, 0)) + pad + 1;
            var h = top + Math.ceil(Math.max(m.actualBoundingBoxDescent, 0)) + pad;
            if (!(w <= SHEET_W && h <= SHEET_H)) return;
            if (sheet && penX + w > SHEET_W) { penX = 0; penY += rowH; rowH = 0; }
            if (!sheet || penY + h > SHEET_H) {
                if (sheets >= MAX_SHEETS) forget();
                var canvas = document.createElement('canvas');
                canvas.width = SHEET_W;
                canvas.height = SHEET_H;
                sheet = canvas.getContext('2d');
                sheet.textBaseline = 'alphabetic';
                sheets++;
                penX = penY = rowH = 0;
            }
            var own = { _context: sheet, textColor: job.textColor, outlineColor: job.outlineColor,
                outlineWidth: job.outlineWidth };
            sheet.font = job.font;
            P._drawTextOutline.call(own, job.text, penX + left + job.part, penY + top, 0xffffffff);
            P._drawTextBody.call(own, job.text, penX + left + job.part, penY + top, 0xffffffff);
            seen.delete(job.key);
            copies.set(job.key, { canvas: sheet.canvas, x: penX, y: penY, w: w, h: h, left: left, top: top });
            penX += w;
            rowH = Math.max(rowH, h);
        };
        var work = function () {
            timer = 0;
            if (fontReady()) for (var n = 0; n < 2 && queue.length; n++) make(queue.shift());
            if (queue.length) timer = setTimeout(work, 20);
        };

        var _drawText = P.drawText;
        P.drawText = function (text, x, y, maxWidth, lineHeight, align) {
            var type = typeof text, ctx = this._context;
            if ((type !== 'string' && type !== 'number') || !ctx || !fontReady() || ctx.globalAlpha !== 1 ||
                    ctx.globalCompositeOperation !== 'source-over') return _drawText.apply(this, arguments);
            text = String(text);
            if (!text.length || text.length > LONGEST) return _drawText.apply(this, arguments);
            if (align !== 'left' && align !== 'center' && align !== 'right') {
                // Anything else leaves the context's own alignment (section 4b).
                align = ctx.textAlign;
                if (align === 'center' || align === 'right') return _drawText.apply(this, arguments);
            }
            var width = this.measureTextWidth(text), space = maxWidth || 0xffffffff;
            if (width > space) return _drawText.apply(this, arguments);
            var left = align === 'right' ? x + space - width : align === 'center' ? x + (space - width) / 2 : x;
            // Inside a longer text every letter rounds from its own place, so there the
            // start is kept exact.
            if (text.length === 1) left = Math.floor(left * 4 + 0.5) / 4;
            var over = Math.floor(left), part = left - over;
            var down = Math.floor(y + lineHeight - (lineHeight - this.fontSize * 0.7) / 2 + 0.5);
            var font = this._makeFontNameText();
            if (!(Math.abs(over) < 1e6 && Math.abs(down) < 1e6)) return _drawText.apply(this, arguments);
            var style = font + '|' + this.textColor + '|' + this.outlineColor + '|' + this.outlineWidth + '|';
            var end = '|' + text, c = copies.get(style + part + end);
            if (!c) {
                var state = seen.get(style + part + end);
                if (state === undefined && seen.size > 2000) { seen.clear(); queue.length = 0; }
                if (state === false || (state === undefined && text.length === 1)) {
                    // A letter seen once will be wanted at the other quarters too.
                    for (var n = 0; n < (text.length === 1 ? 4 : 1); n++) {
                        var at = (part + n / 4) % 1, key = style + at + end;
                        if (seen.get(key) || copies.has(key)) continue;
                        seen.set(key, true);
                        queue.push({ key: key, text: text, font: font, part: at, textColor: this.textColor,
                            outlineColor: this.outlineColor, outlineWidth: this.outlineWidth });
                    }
                    if (!timer) timer = setTimeout(work, 20);
                } else if (state === undefined) {
                    seen.set(style + part + end, false);
                }
                return _drawText.apply(this, arguments);
            }
            ctx.drawImage(c.canvas, c.x, c.y, c.w, c.h, over - c.left, down - c.top, c.w, c.h);
            this._setDirty();
        };
        return true;
    }

    //-------------------------------------------------------------------------
    // 7b. Sound effects
    //
    // MV makes a new WebAudio for every sound effect it plays, and each one reads its
    // file through the browser process, scans the bytes for loop tags and decodes
    // them again: a footstep on every step with YEP_FootstepSounds, 2.6% of the logic
    // step while walking on map 31. A decoded effect of up to four seconds is kept, up
    // to 16 MB of samples, oldest first out, and a later play of the same file takes
    // the same samples and loop points at once instead of after the read and decode.
    // Music, ambience and jingles load as before.
    //-------------------------------------------------------------------------
    function installSeCache() {
        if (typeof WebAudio === 'undefined' || typeof AudioManager === 'undefined' ||
                !WebAudio.prototype._load || !WebAudio.prototype._onLoad) return;
        var MAX_SECONDS = 4, LIMIT = 4e6;   // samples kept, all channels: 16 MB of floats
        var kept = new Map(), total = 0, hits = 0, misses = 0;
        var isSe = function (url) {
            return typeof url === 'string' && url.indexOf(AudioManager._path + 'se/') === 0;
        };
        var _load = WebAudio.prototype._load, _onLoad = WebAudio.prototype._onLoad;
        WebAudio.prototype._load = function (url) {
            var hit = WebAudio._context && isSe(url) ? kept.get(url) : undefined;
            if (hit) {
                kept.delete(url);
                kept.set(url, hit);         // most recently used last
                hits++;
                this._buffer = hit.buffer;
                this._totalTime = hit.totalTime;
                this._sampleRate = hit.sampleRate;
                this._loopStart = hit.loopStart;
                this._loopLength = hit.loopLength;
                this._onLoad();
                return;
            }
            this._fnhSe = isSe(url) ? url : null;
            return _load.apply(this, arguments);
        };
        WebAudio.prototype._onLoad = function () {
            var url = this._fnhSe, b = this._buffer;
            if (url && b) {
                this._fnhSe = null;
                misses++;
                if (b.duration <= MAX_SECONDS && !kept.has(url)) {
                    var size = b.length * b.numberOfChannels;
                    kept.set(url, { buffer: b, totalTime: this._totalTime, sampleRate: this._sampleRate,
                                    loopStart: this._loopStart, loopLength: this._loopLength, size: size });
                    total += size;
                    while (total > LIMIT && kept.size > 1) {
                        var oldest = kept.keys().next().value;
                        total -= kept.get(oldest).size;
                        kept.delete(oldest);
                    }
                }
            }
            return _onLoad.apply(this, arguments);
        };
        if (process.env.FNH_FRAMEPROF === '1' || CFG.verbose) {
            var lastLine = '';
            setInterval(function () {
                var line = 'sound effects: ' + hits + ' played from memory, ' + misses + ' read from the card, ' +
                    kept.size + ' kept (' + (total * 4 / 1048576).toFixed(1) + ' MB)';
                if (line !== lastLine && hits + misses > 0) { lastLine = line; log(line); }
            }, 30000);
        }
        log('sound effects decoded once and kept');
    }

    //-------------------------------------------------------------------------
    // 7c. Music and ambience, a few seconds at a time
    //
    // MV decodes a whole track before it plays a note of it: 25 MB for the longest
    // ambience, 36-55 MB with the music and what is waiting to be collected. And it
    // does so again at every fight, every return from one and most map changes,
    // 2-11 s of one core on the device just as the new scene starts. Here the file
    // stays as it is (1 MB at most, the last three are kept) and is decoded in slices
    // of four seconds, six to eleven seconds ahead, into a ring of twelve that the
    // audio thread plays in a loop. It is the same decoder, and on the device the
    // samples came out the same, every one. Volume, pan, pitch, fades, the position saved for after a fight and
    // LOOPSTART/LOOPLENGTH work as before, since only the source node is replaced.
    // Tracks under ten seconds, files at another sample rate than the audio context
    // and anything that is not plain Ogg Vorbis load as before, and so does a file the
    // decoder refuses. FNH_MUSIC_STREAM=0 turns this off.
    //-------------------------------------------------------------------------
    function installMusicStream() {
        if (typeof WebAudio === 'undefined' || typeof AudioManager === 'undefined' ||
                !WebAudio.prototype._load || !WebAudio.prototype._onXhrLoad || !WebAudio.prototype._startPlaying) return;
        // Seconds: shortest track, ring, decode more below this, per slice; ms between looks; files kept.
        var MIN_SECONDS = 10, RING = 12, AHEAD = 6, SLICE = 4, TICK = 500, KEEP = 3;
        var files = new Map(), stats = { started: 0, late: 0, refused: 0 };

        var isMusic = function (url) {
            return typeof url === 'string' && url.indexOf(AudioManager._path) === 0 &&
                /^(bgm|bgs|me)\//.test(url.slice(AudioManager._path.length));
        };

        // The pages of an Ogg file with one Vorbis stream. A page's granule position is
        // the number of samples up to the end of the last packet that ends on it.
        var parse = function (bytes, rate) {
            var i = 0, n = bytes.length, view = new DataView(bytes.buffer, bytes.byteOffset, n);
            var pages = [], serial = null, ends = 0, head = 0;
            while (i + 27 <= n) {
                if (view.getUint32(i, false) !== 0x4f676753) return null;           // 'OggS'
                var id = view.getUint32(i + 14, true), count = bytes[i + 26], end = i + 27 + count, ended = 0;
                if (serial === null) serial = id; else if (serial !== id) return null;
                if (end > n) return null;
                for (var s = 0; s < count; s++) {
                    var size = bytes[i + 27 + s];
                    end += size;
                    if (size < 255) ended++;
                }
                if (end > n) return null;
                if (ends < 3) {                 // the three header packets have pages of their own
                    ends += ended;
                    if (ends > 3) return null;
                    head = end;
                } else {
                    var granule = view.getUint32(i + 6, true) + view.getInt32(i + 10, true) * 4294967296;
                    // Pages on which no packet ends go with the next one that has one.
                    var open = pages.length && !pages[pages.length - 1].ended ? pages.pop() : null;
                    pages.push({ start: open ? open.start : i, end: end, granule: granule, ended: ended > 0,
                                 whole: open ? open.whole : !(bytes[i + 5] & 1) });
                }
                i = end;
            }
            if (i !== n || !pages.length || !pages[pages.length - 1].ended) return null;
            var at = 28;                        // the first page of a Vorbis stream is always this long
            if (bytes[at] !== 1 || String.fromCharCode.apply(null, bytes.subarray(at + 1, at + 7)) !== 'vorbis' ||
                    view.getUint32(at + 12, true) !== rate) return null;
            for (var p = 1; p < pages.length; p++) if (pages[p].granule < pages[p - 1].granule) return null;
            var total = pages[pages.length - 1].granule, channels = bytes[at + 11];
            // The names WebAudio reads off an AudioBuffer.
            return { bytes: bytes, head: head, pages: pages, block: 1 << (bytes[at + 28] >> 4), fnhStream: true,
                     numberOfChannels: channels, sampleRate: rate, length: total, duration: total / rate };
        };

        // Decodes a file in slices from any sample on, round the loop if there is one, and
        // hands them to write(AudioBuffer, first sample to use, how many), which returns how
        // many it had room for. A slice is the file's header and a run of its pages, a small
        // Ogg file of its own. The first packet in it gives no samples, it is only what the
        // second is added to, so a slice starts a page early.
        var Reader = function (file, from, loopStart, loopEnd, write, fail) {
            var self = this, pos = from, busy = false, closed = false, pages = file.pages;
            this.done = false;
            this.busy = function () { return busy; };
            this.close = function () { closed = true; };
            this.feed = function (samples) {
                if (busy || closed || this.done) return;
                if (pos >= loopEnd) {
                    if (loopStart === null) { this.done = true; write(null, 0, 0); return; }
                    pos = loopStart;
                }
                var first = 0, last;
                for (var a = 1, b = pages.length - 1; a <= b;) {
                    var mid = (a + b) >> 1;
                    if (pages[mid - 1].granule + file.block <= pos) { first = mid; a = mid + 1; } else b = mid - 1;
                }
                while (first > 0 && !pages[first].whole) first--;
                var upTo = Math.min(pos + samples, loopEnd);
                for (last = first; last < pages.length - 1 && pages[last].granule < upTo;) last++;
                // The last page's position leaves out the end of its last packet. The decoder
                // needs a page before it to know how much.
                if (first === pages.length - 1 && first > 0) do first--; while (first > 0 && !pages[first].whole);
                var body = file.bytes.subarray(pages[first].start, pages[last].end);
                var slice = new Uint8Array(file.head + body.length);
                slice.set(file.bytes.subarray(0, file.head));
                slice.set(body, file.head);
                busy = true;
                WebAudio._context.decodeAudioData(slice.buffer, function (buffer) {
                    busy = false;
                    if (closed) return;
                    var start = pages[last].granule - buffer.length;
                    var n = Math.min(pages[last].granule, loopEnd) - pos;
                    if (start > pos || n <= 0 || buffer.sampleRate !== file.sampleRate) return error('slice at ' + start + ' for ' + pos);
                    pos += write(buffer, pos - start, n);
                }, error);
            };
            var error = function (e) { busy = false; if (!closed) { self.close(); fail(e); } };
        };

        // Stands in for the AudioBufferSourceNode of a WebAudio.
        var Source = function (owner, file, loop, offset) {
            var ctx = WebAudio._context, rate = file.sampleRate, pitch = owner._pitch || 1, self = this;
            var size = Math.round(RING * rate), ring = ctx.createBuffer(file.numberOfChannels, size, rate);
            var lanes = [], written = 0, startedAt = 0, node = null, timer = null, stopped = false;
            for (var c = 0; c < file.numberOfChannels; c++) lanes.push(ring.getChannelData(c));
            var loopEnd = file.length, loopStart = null;
            if (loop) {
                loopStart = Math.round(owner._loopStart * rate);
                loopEnd = Math.min(file.length, Math.round((owner._loopStart + owner._loopLength) * rate));
                if (!(loopStart >= 0 && loopEnd > loopStart)) { loopStart = 0; loopEnd = file.length; }
            }
            var from = Math.max(0, Math.round(offset * rate));
            if (from >= loopEnd) from = loop ? loopStart + (from - loopStart) % (loopEnd - loopStart) : loopEnd;
            this.loop = loop;
            var played = function () { return node ? Math.max(0, (ctx.currentTime - startedAt) * rate * pitch) : 0; };
            var write = function (buffer, skip, count) {
                if (stopped) return 0;
                // Never over what has yet to be heard, with a second to spare.
                var used = Math.floor(played());
                if (!buffer) count = used + size - rate - written;              // the end: silence from here
                else count = Math.min(count, used + size - rate - written);
                for (var l = 0; l < lanes.length; l++) {
                    var from = buffer && buffer.getChannelData(l);
                    for (var o = 0; o < count;) {
                        var at = (written + o) % size, n = Math.min(count - o, size - at);
                        if (from) lanes[l].set(from.subarray(skip + o, skip + o + n), at); else lanes[l].fill(0, at, at + n);
                        o += n;
                    }
                }
                count = Math.max(count, 0);
                written = buffer ? written + count : Infinity;
                if (!node) { begin(); setTimeout(tick, 0); }     // once the reader has moved on
                return count;
            };
            var begin = function () {
                node = ctx.createBufferSource();
                node.buffer = ring;
                node.loop = true;
                node.playbackRate.setValueAtTime(pitch, ctx.currentTime);
                node.connect(owner._gainNode);
                startedAt = ctx.currentTime;
                node.start(0, 0);
                // The clock MV reads the position from runs from here.
                owner._startTime = startedAt - offset / pitch;
                owner._removeEndTimer();
                owner._createEndTimer();
            };
            var fail = function (e) {
                if (stopped) return;
                stats.refused++;
                log('music: ' + owner._url + ' is decoded whole, the decoder said ' + e);
                files.delete(owner._url);
                decodeWhole(owner, file.bytes);
            };
            var reader = new Reader(file, from, loopStart, loopEnd, write, fail);
            var tick = function () {
                if (stopped || reader.done) return;
                var ahead = (written - played()) / (rate * pitch);
                if (node && ahead < 0) {        // the game stood still for longer than was decoded
                    stats.late++;
                    owner._startPlaying(loop, owner.seek());
                    return;
                }
                if (ahead < AHEAD) reader.feed((node ? SLICE : 1) * rate * pitch);
            };
            timer = setInterval(tick, TICK);
            tick();
            stats.started++;
            this.stop = function () {
                if (stopped) return;
                stopped = true;
                clearInterval(timer);
                reader.close();
                if (node) { node.stop(0); node.disconnect(); node.buffer = null; node = null; }
            };
            if (window.__fnhMusicTest) window.__fnhMusicTest(this, { ring: ring, written: function () { return written; },
                played: played, node: function () { return node; }, from: from, loopStart: loopStart, loopEnd: loopEnd,
                file: file, Reader: Reader });
        };

        // MV's own way, for a file the decoder refused.
        var decodeWhole = function (audio, bytes) {
            var source = audio._sourceNode, loop = !!source && source.loop, pos = source ? audio.seek() : 0;
            WebAudio._context.decodeAudioData(bytes.slice().buffer, function (buffer) {
                audio._buffer = buffer;
                if (source && audio._sourceNode === source) audio._startPlaying(loop, pos % buffer.duration);
            });
        };

        var use = function (audio, file) {
            audio._buffer = file;
            audio._totalTime = file.duration;
            audio._sampleRate = file.sampleRate;
            if (file.loopLength > 0) {
                audio._loopStart = file.loopStart / file.sampleRate;
                audio._loopLength = file.loopLength / file.sampleRate;
            } else {
                audio._loopStart = 0;
                audio._loopLength = file.duration;
            }
            files.delete(audio._url);
            files.set(audio._url, file);            // most recently used last
            while (files.size > KEEP) files.delete(files.keys().next().value);
            audio._onLoad();
        };
        var _load = WebAudio.prototype._load;
        WebAudio.prototype._load = function (url) {
            var file = WebAudio._context && files.get(url);
            if (file) {
                this._url = url;                // initialize sets it after this call
                return use(this, file);
            }
            return _load.apply(this, arguments);
        };
        var _onXhrLoad = WebAudio.prototype._onXhrLoad;
        WebAudio.prototype._onXhrLoad = function (xhr) {
            var file = null;
            if (isMusic(this._url) && !Decrypter.hasEncryptedAudio) {
                try { file = parse(new Uint8Array(xhr.response), WebAudio._context.sampleRate); } catch (e) { file = null; }
            }
            if (!file || file.duration < MIN_SECONDS) return _onXhrLoad.apply(this, arguments);
            this._readLoopComments(file.bytes);
            file.loopStart = this._loopStart;
            file.loopLength = this._loopLength;
            use(this, file);
        };
        var _startPlaying = WebAudio.prototype._startPlaying;
        WebAudio.prototype._startPlaying = function (loop, offset) {
            var file = this._buffer;
            if (!file || !file.fnhStream) return _startPlaying.apply(this, arguments);
            var ctx = WebAudio._context;
            this._removeEndTimer();
            this._removeNodes();
            this._gainNode = ctx.createGain();
            this._gainNode.gain.setValueAtTime(this._volume, ctx.currentTime);
            this._pannerNode = ctx.createPanner();
            this._pannerNode.panningModel = 'equalpower';
            this._updatePanner();
            this._gainNode.connect(this._pannerNode);
            this._pannerNode.connect(WebAudio._masterGainNode);
            this._startTime = ctx.currentTime - offset / this._pitch;
            this._sourceNode = new Source(this, file, loop, offset);
            this._createEndTimer();
        };
        if (process.env.FNH_FRAMEPROF === '1' || CFG.verbose) {
            var lastLine = '';
            setInterval(function () {
                var line = 'music: ' + stats.started + ' starts, ' + stats.late + ' ran dry, ' + stats.refused + ' refused';
                if (line !== lastLine && stats.started) { lastLine = line; log(line); }
            }, 30000);
        }
        log('music and ambience decoded as they play');
    }

    //-------------------------------------------------------------------------
    // Save files that survive the power going off; see the call in the
    // DOMContentLoaded handler.
    //
    // MV empties the save file and writes the new save into it, then deletes the
    // backup. The card gets the data up to half a minute later, so a handheld switched
    // off before that could be left with half a save and no backup. And when a save
    // fails, on a full card for one, MV deletes the save file and puts the backup in
    // its place, which may be an older one or none.
    //
    // Here a save goes to a file of its own (.tmp), is waited for until it is on the
    // card, and then takes the old file's name: at any moment one of them is whole. The
    // save before it stays as file<N>.rpgsave.bak. The backup is used when the save file
    // is missing or damaged. The files hold the same bytes as before.
    // FNH_SAFE_SAVE=0 turns this off.
    //-------------------------------------------------------------------------
    function installSafeSave() {
        var S = StorageManager, saving = false, checked = false;

        var onCard = function (file) {
            var fd = fs.openSync(file, 'r');
            try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        };
        var write = function (file, data) {
            var tmp = file + '.tmp';
            try {
                fs.writeFileSync(tmp, data);
                onCard(tmp);
                fs.renameSync(tmp, file);
            } catch (e) {
                try { fs.unlinkSync(tmp); } catch (e2) {}
                throw e;
            }
            // The new name too. The save itself is written by now.
            try { onCard(file); } catch (e) { log('save: ' + e); }
        };
        // What a save file is made of: base64, in full groups of four. A file cut off by
        // the power has a hole of zeros at its end or is empty.
        var whole = function (data) {
            return data.length > 0 && data.length % 4 === 0 && data[data.length - 1] !== 0 && data[0] !== 0;
        };
        var keepCopy = function (file) {
            if (!fs.existsSync(file)) return;
            var data = fs.readFileSync(file);
            if (whole(data)) write(file + '.bak', data);    // never a damaged file over a good backup
        };
        var read = function (file) {
            try {
                var json = LZString.decompressFromBase64(fs.readFileSync(file, { encoding: 'utf8' }));
                var last = json ? json.charAt(json.length - 1) : '';
                return last === '}' || last === ']' ? json : null;
            } catch (e) { return null; }
        };
        // Once, before the first file is read: a save whose name was lost with the power
        // gets its backup back.
        var check = function () {
            if (checked) return;
            checked = true;
            try {
                var dir = S.localFileDirectoryPath();
                if (!fs.existsSync(dir)) return;
                fs.readdirSync(dir).forEach(function (name) {
                    if (!/^[^.].*\.rpgsave\.bak$/.test(name)) return;
                    var bak = dir + name, file = bak.slice(0, -4);
                    if (fs.existsSync(file) || !read(bak)) return;
                    write(file, fs.readFileSync(bak));
                    log('save: ' + name.slice(0, -4) + ' was missing, its backup was put back');
                });
            } catch (e) { log('save: backups not checked, ' + e); }
        };

        S.saveToLocalFile = function (savefileId, json) {
            var data = LZString.compressToBase64(json), t0 = performance.now();
            var dir = this.localFileDirectoryPath(), file = this.localFilePath(savefileId);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir);
            // MV backs up the saves only, not the list of them and the options.
            if (savefileId <= 0) try { keepCopy(file); } catch (e) { log('save: no backup, ' + e); }
            write(file, data);
            log('save: ' + file.replace(/^.*[\\\/]/, '') + ' on the card in ' + (performance.now() - t0).toFixed(0) + ' ms');
        };
        S.loadFromLocalFile = function (savefileId) {
            check();
            var file = this.localFilePath(savefileId), json = read(file);
            if (json !== null) return json;
            var bak = read(file + '.bak');
            if (bak !== null) {
                log('save: ' + file.replace(/^.*[\\\/]/, '') + ' cannot be read, using its backup');
                return bak;
            }
            return LZString.decompressFromBase64(fs.existsSync(file) ? fs.readFileSync(file, { encoding: 'utf8' }) : null);
        };

        var _backup = S.backup, _clean = S.cleanBackup, _remove = S.remove, _restore = S.restoreBackup;
        S.backup = function (savefileId) {
            if (!this.isLocalMode()) return _backup.apply(this, arguments);
            keepCopy(this.localFilePath(savefileId));
        };
        S.cleanBackup = function () {
            if (!this.isLocalMode()) return _clean.apply(this, arguments);
        };
        // DataManager.saveGame's rescue. A save that failed has not touched the old file,
        // so there is nothing to remove, and nothing to restore unless the file is gone.
        var _saveGame = DataManager.saveGame;
        DataManager.saveGame = function () {
            saving = true;
            try { return _saveGame.apply(this, arguments); } finally { saving = false; }
        };
        S.remove = function () {
            if (saving && this.isLocalMode()) return;
            return _remove.apply(this, arguments);
        };
        S.restoreBackup = function (savefileId) {
            if (!this.isLocalMode()) return _restore.apply(this, arguments);
            var file = this.localFilePath(savefileId);
            if (!fs.existsSync(file) && read(file + '.bak')) write(file, fs.readFileSync(file + '.bak'));
        };
        log('saves: written beside the old file, which stays as a backup');
    }

    //-------------------------------------------------------------------------
    // LZString for saves; see the call in the DOMContentLoaded handler.
    //-------------------------------------------------------------------------
    function installFastLZString() {
        var origCompress = LZString.compress, origBase64 = LZString.compressToBase64;
        var NodeBuffer = typeof Buffer !== 'undefined' ? Buffer : null;
        try { if (!NodeBuffer) NodeBuffer = require('buffer').Buffer; } catch (e) {}

        // LZString 1.3.x compress(): the same dictionary and the same bits, but a phrase
        // is a number (the phrase it extends) and a character, looked up in a hash table,
        // instead of a string of its own. An entry is two numbers side by side, so that
        // looking at one costs a single trip to memory: the phrase in 24 bits and the
        // character's low byte, then the entry's own number and the high byte.
        var phrasesOf = function (input) {
            var len = input.length, size = 4096, i, h, a, b;
            while (size < len >> 3) size <<= 1;
            var mask = size - 1, used = 0, table = new Int32Array(size * 2);
            var single = new Int32Array(65536), unsent = new Uint8Array(65536);     // per character
            // What to write: a phrase's number, or ~character the first time one is used.
            var codes = new Int32Array((len >> 3) + 1024), n = 0;
            var dictSize = 3, cur = 0, curChar = -1;
            for (i = 0; i < len; i++) {
                var c = input.charCodeAt(i), s = single[c];
                if (s === 0) { s = single[c] = dictSize++; unsent[c] = 1; }
                if (cur === 0) { cur = s; curChar = c; continue; }
                a = cur | c << 24;
                b = c >> 8 << 24;
                h = Math.imul(a, 0x9E3779B1) ^ b;
                h = (h ^ h >>> 15) & mask;
                var e = table[h * 2 + 1];
                while (e !== 0 && (table[h * 2] !== a || (e & 0xFF000000) !== b)) {
                    h = h + 1 & mask;
                    e = table[h * 2 + 1];
                }
                if (e !== 0) { cur = e & 0xFFFFFF; curChar = -1; continue; }
                if (n === codes.length) { var longer = new Int32Array(n * 2); longer.set(codes); codes = longer; }
                if (curChar >= 0 && unsent[curChar] === 1) { codes[n++] = ~curChar; unsent[curChar] = 0; } else codes[n++] = cur;
                table[h * 2] = a;
                table[h * 2 + 1] = dictSize++ | b;
                if (dictSize > 0xFFFFFF) return null;
                if (++used * 4 > size * 3) {
                    var old = table;
                    size *= 2;
                    mask = size - 1;
                    table = new Int32Array(size * 2);
                    for (var j = 0; j < old.length; j += 2) {
                        if (old[j + 1] === 0) continue;
                        h = Math.imul(old[j], 0x9E3779B1) ^ (old[j + 1] & 0xFF000000);
                        h = (h ^ h >>> 15) & mask;
                        while (table[h * 2 + 1] !== 0) h = h + 1 & mask;
                        table[h * 2] = old[j];
                        table[h * 2 + 1] = old[j + 1];
                    }
                }
                cur = s;
                curChar = c;
            }
            if (cur !== 0) {
                if (n === codes.length) { var last = new Int32Array(n + 1); last.set(codes); codes = last; }
                codes[n++] = curChar >= 0 && unsent[curChar] === 1 ? ~curChar : cur;
            }
            return codes.subarray(0, n);
        };
        // The 16-bit words compress() returns, as bytes, high byte first. Numbers go in
        // lowest bit first, with one bit more each time the dictionary has doubled.
        var pack = function (codes) {
            var n = codes.length, out = new Uint8Array(n * 5 + 16), pos = 0, acc = 0, left = 8;
            var numBits = 2, enlargeIn = 2, value, count, extra, extraBits;
            for (var i = 0; i <= n; i++) {
                extraBits = 0;
                extra = 0;
                value = i < n ? codes[i] : 2;           // 2 ends it
                count = numBits;
                if (value < 0) {
                    extra = ~value;
                    extraBits = extra < 256 ? 8 : 16;
                    value = extra < 256 ? 0 : 1;
                }
                for (;;) {
                    while (count > 0) {
                        acc = acc << 1 | value & 1;
                        value >>= 1;
                        count--;
                        if (--left === 0) { out[pos++] = acc; acc = 0; left = 8; }
                    }
                    if (extraBits === 0) break;
                    value = extra;
                    count = extraBits;
                    extraBits = 0;
                    if (--enlargeIn === 0) { enlargeIn = 1 << numBits; numBits++; }
                }
                if (--enlargeIn === 0) { enlargeIn = 1 << numBits; numBits++; }
            }
            // The word it is in is filled up, a whole empty one if it had just begun.
            do {
                acc <<= 1;
                if (--left === 0) { out[pos++] = acc; acc = 0; left = 8; }
            } while (left !== 8 || pos & 1);
            return out.subarray(0, pos);
        };
        // The original keeps its dictionary in a plain object, where a phrase
        // "__proto__" cannot be stored. Its output for such input differs, so it
        // gets the original.
        var fits = function (input) {
            return typeof input === 'string' && input.indexOf('__proto__') === -1;
        };
        var fastCompress = function (input) {
            var codes = fits(input) ? phrasesOf(input) : null;
            if (codes === null) return origCompress.apply(LZString, arguments);
            var bytes = pack(codes), parts = [], out = [];
            for (var i = 0; i < bytes.length; i += 2) {
                out.push(bytes[i] << 8 | bytes[i + 1]);
                if (out.length === 8192) { parts.push(String.fromCharCode.apply(null, out)); out = []; }
            }
            parts.push(String.fromCharCode.apply(null, out));
            return parts.join('');
        };
        // compressToBase64 in 1.3.x is standard padded base64 of the 16-bit words
        // compress() returns, high byte first.
        var fastBase64 = function (input) {
            if (input == null) return '';
            var codes = fits(input) ? phrasesOf(input) : null;
            if (codes === null) return origBase64.apply(LZString, arguments);
            var b = pack(codes);
            return NodeBuffer.from(b.buffer, b.byteOffset, b.length).toString('base64');
        };

        // Check against the LZString the game shipped before trusting either.
        var sample = JSON.stringify({ a: 'Fear & Hunger \u00e9\u4e2d\ud83d\ude00', n: [1, 22, 333, 4444], s: 'abcabcabcabd'.repeat(60),
            o: Array.apply(null, Array(80)).map(function (_, i) { return { id: i, name: 'item' + (i % 7), on: i % 3 === 0 }; }) });
        var wantCompress = origCompress.call(LZString, sample);
        var wantBase64 = origBase64.call(LZString, sample);
        if (fastCompress(sample) !== wantCompress) {
            log('LZString: not the 1.3.x this was written for, saves use the original');
            return;
        }
        LZString.compress = fastCompress;
        var base64 = NodeBuffer ? 'native base64' : 'original base64';
        if (NodeBuffer && fastBase64(sample) === wantBase64) {
            LZString.compressToBase64 = fastBase64;
        } else {
            base64 = 'original base64';
        }
        if (LZString.compressToBase64.call(LZString, sample) !== wantBase64) {
            LZString.compress = origCompress;
            LZString.compressToBase64 = origBase64;
            log('LZString: self test failed, saves use the original');
            return;
        }
        log('LZString: fast compressor and ' + base64 + ' for saves');

        // V8 runs new code slowly until it has seen enough of it, and forgets code that has
        // not run for a while: the first save of a session, often the only one, took 1.1 s
        // to compress instead of 0.45. So while the save screen is up, compress some text
        // for nothing, a little between frames, until it goes fast.
        if (typeof Scene_Save === 'undefined' || !Scene_Save.prototype.start) return;
        var _start = Scene_Save.prototype.start, PIECE = 12000;
        Scene_Save.prototype.start = function () {
            var scene = this, text = '', round = 0;
            var warm = function () {
                try {
                    if (SceneManager._scene !== scene || round >= 60) return;
                    if (!text) text = JSON.stringify($dataSystem);
                    var at = round * PIECE % Math.max(1, text.length - PIECE);
                    pack(phrasesOf(text.substr(at, PIECE)));
                    round++;
                    setTimeout(warm, 15);
                } catch (e) { log('LZString: not warmed up, ' + e); }
            };
            setTimeout(warm, 50);
            return _start.apply(this, arguments);
        };
    }

    //-------------------------------------------------------------------------
    // Saving and loading without leaving the game's objects slow; see the call in
    // the DOMContentLoaded handler.
    //
    // V8 keeps an object's fields at fixed offsets until a field is deleted; after
    // that the object is a hash table for good, and every read of it is a lookup.
    // MV 1.6.0's JsonEx writes '@c' (and '@' on class instances) into every object it
    // saves, then deletes them again - so one save turned all 386 events of map 31,
    // their interpreters and their move routes into hash tables, and the map's logic
    // went from 11.5 to 26 ms per step and stayed there (measured on the device; the
    // player's session showed the same, 9.2 -> 23.4 ms, from the save on). Loading
    // is worse: _decode gives each object its class and _cleanMetadata deletes the
    // marks after, so every object of a loaded game - player, party, actors, the
    // map's events - starts out a hash table (1 of 37,604 objects of a save kept its
    // layout). Battles go through the same code, the battle plugins deep-copy actors
    // and actions with JsonEx.makeDeepCopy.
    //
    // Saving here builds the tree MV's _encode would make out of new objects and
    // never writes to the game's; loading builds each object from an object literal
    // of its own keys and gives it its class after, without a delete. Checked on six
    // saves: the same objects (keys, order, values, classes, shared references) and
    // save files byte for byte the same as MV's, in under half the time. Anything
    // the copy cannot do the same way (toJSON, keys starting with '@') goes to MV's
    // code, and so does everything if the check below disagrees.
    //-------------------------------------------------------------------------
    function installFastJsonEx() {
        if (typeof JsonEx === 'undefined' || typeof JsonEx._encode !== 'function' ||
            typeof JsonEx._decode !== 'function' || typeof JsonEx._getConstructorName !== 'function' ||
            typeof JsonEx._generateId !== 'function' || typeof JsonEx.stringify !== 'function' ||
            typeof JsonEx.parse !== 'function') {
            log('JsonEx: not the MV 1.6 one, saves and loads left as they are');
            return;
        }
        var origStringify = JsonEx.stringify, origParse = JsonEx.parse;
        var toStr = Object.prototype.toString, hasOwn = Object.prototype.hasOwnProperty;
        var GIVE_UP = { giveUp: true };

        function encodeCopy(root) {
            var seen = new Map(), maxDepth = JsonEx.maxDepth;
            // Not an Object/Array: MV leaves it in place and JSON.stringify writes it.
            // Had it held objects, MV's version would have written their marks too.
            function plainLeaf(v) {
                if (typeof v.toJSON === 'function') {
                    if (toStr.call(v) === '[object Date]') return;
                    throw GIVE_UP;
                }
                for (var k in v) {
                    if (hasOwn.call(v, k) && v[k] && typeof v[k] === 'object') throw GIVE_UP;
                }
            }
            // depth counts as _encode's does: +2 per level, checked on every child.
            function enc(value, depth) {
                if (typeof value.toJSON === 'function') throw GIVE_UP;
                var id = JsonEx._generateId();
                seen.set(value, id);
                var name = JsonEx._getConstructorName(value);
                var named = name !== 'Object' && name !== 'Array';
                var out = toStr.call(value) === '[object Array]' ? new Array(value.length) : {};
                var deep = depth + 2 >= maxDepth;
                if (named && deep) throw new Error('Object too deep');
                for (var key in value) {
                    if (!value.hasOwnProperty(key)) continue;
                    if (key.charCodeAt(0) === 64) throw GIVE_UP;
                    var v = value[key];
                    if (v && typeof v === 'object') {
                        var ref = seen.get(v);
                        if (ref !== undefined) { out[key] = { '@r': ref }; continue; }
                        if (deep) throw new Error('Object too deep');
                        var t = toStr.call(v);
                        if (t === '[object Object]' || t === '[object Array]') {
                            var e = enc(v, depth + 2);
                            out[key] = v instanceof Array ? { '@c': seen.get(v), '@a': e } : e;
                        } else {
                            plainLeaf(v);
                            out[key] = v;
                        }
                    } else {
                        if (deep) throw new Error('Object too deep');
                        out[key] = v;
                    }
                }
                out['@c'] = id;
                if (named) out['@'] = name;
                return out;
            }
            JsonEx._id = 1;
            if (1 >= maxDepth) throw new Error('Object too deep');
            var t = toStr.call(root);
            if (t !== '[object Object]' && t !== '[object Array]') return JSON.stringify(root);
            return JSON.stringify(enc(root, 1));
        }

        // One small function per key list, returning an object literal of those keys:
        // V8 lays such objects out flat however many keys they have, where adding keys
        // one by one through a variable name gives up after sixteen.
        var builders = new Map(), builderCount = 0, MAX_BUILDERS = 3000, MAX_KEYS = 200;
        function builderFor(names, n) {
            var sig = names.join('\u0001');
            var b = builders.get(sig);
            if (b !== undefined) {
                for (var i = 0; i < n; i++) if (b.names[i] !== names[i]) return null;
                return b;
            }
            if (builderCount >= MAX_BUILDERS) return null;
            var src = 'return {';
            for (var j = 0; j < n; j++) src += (j ? ',' : '') + JSON.stringify(names[j]) + ':a[' + j + ']';
            b = new Function('a', src + '};');
            b.names = names.slice(0, n);
            builders.set(sig, b);
            builderCount++;
            return b;
        }
        function decodeFast(json) {
            var registry = {}, links = [];
            function child(c, holder, key) {
                if (!c || typeof c !== 'object') return c;
                if (c['@a']) {
                    var body = c['@a'];
                    if (!Array.isArray(body)) throw GIVE_UP;
                    decArray(body, c['@c']);
                    return body;
                }
                if (c['@r']) {
                    links.push(holder, key, c['@r']);
                    return c;
                }
                if (Array.isArray(c)) { decArray(c, undefined); return c; }
                return decObject(c);
            }
            function decArray(arr, id) {
                registry[id] = arr;
                for (var i = 0, n = arr.length; i < n; i++) {
                    var c = arr[i];
                    if (c && typeof c === 'object') {
                        var d = child(c, arr, i);
                        if (d !== c) arr[i] = d;
                    }
                }
            }
            function decObject(v) {
                var keys = Object.keys(v), n = 0, cls, hasCls = false, id;
                var names = [], vals = [], refs = null;
                for (var i = 0; i < keys.length; i++) {
                    var k = keys[i];
                    if (k === '@c') { id = v[k]; continue; }
                    if (k === '@') { cls = v[k]; hasCls = true; continue; }
                    if (k === '__proto__') throw GIVE_UP;
                    var c = v[k];
                    if (c && typeof c === 'object' && c['@r'] && !c['@a']) {
                        (refs || (refs = [])).push(n, c['@r']);
                        c = null;
                    } else {
                        c = child(c, null, null);
                    }
                    names[n] = k; vals[n] = c; n++;
                }
                var b = n <= MAX_KEYS ? builderFor(names, n) : null, o;
                if (b) {
                    o = b(vals);
                } else {
                    o = {};
                    for (var j = 0; j < n; j++) o[names[j]] = vals[j];
                }
                if (hasCls) {
                    if (cls === null) {
                        Object.setPrototypeOf(o, null);
                    } else if (cls) {
                        var ctor = window[cls];
                        if (ctor) Object.setPrototypeOf(o, ctor.prototype);
                    }
                }
                registry[id] = o;
                if (refs) for (var r = 0; r < refs.length; r += 2) links.push(o, names[refs[r]], refs[r + 1]);
                return o;
            }
            var root = JSON.parse(json), out;
            if (!root || typeof root !== 'object') return root;
            if (Array.isArray(root)) { decArray(root, undefined); out = root; } else { out = decObject(root); }
            for (var l = 0; l < links.length; l += 3) links[l][links[l + 1]] = registry[links[l + 2]];
            return out;
        }

        var newStringify = function (object) {
            try {
                return encodeCopy(object);
            } catch (e) {
                if (e !== GIVE_UP) throw e;
                log('JsonEx: an object with toJSON or an @ key, saved the MV way');
                return origStringify.call(this, object);
            }
        };
        var newParse = function (json) {
            try {
                return decodeFast(json);
            } catch (e) {
                if (e !== GIVE_UP) throw e;
                log('JsonEx: unexpected save layout, loaded the MV way');
                return origParse.call(this, json);
            }
        };

        // Check against the JsonEx the game shipped: shared and circular references,
        // arrays in arrays, holes, a Date, a class instance.
        try {
            var sample = function () {
                var item = new Game_Item();
                var shared = { a: 1, list: [1, [2, [3]], { b: 'x' }] };
                var arr = [1, , 3];
                var root = { item: item, shared: shared, again: shared, arr: arr, arr2: arr, list2: shared.list,
                             n: null, d: new Date(0), s: 'a"b\u2028', f: 1.5, k: { 2: 'two', 1: 'one', z: [] } };
                root.self = root; item.owner = root;
                return root;
            };
            var want = origStringify.call(JsonEx, sample());
            var got = newStringify.call(JsonEx, sample());
            var back = newParse.call(JsonEx, want), backMv = origParse.call(JsonEx, want);
            if (got !== want || origStringify.call(JsonEx, back) !== origStringify.call(JsonEx, backMv) ||
                !(back.item instanceof Game_Item) || back.self !== back || back.item.owner !== back ||
                back.again !== back.shared || back.list2 !== back.shared.list || back.arr2 !== back.arr) {
                log('JsonEx: self test failed, saves and loads use the original');
                return;
            }
        } catch (e) {
            log('JsonEx: self test threw (' + e.message + '), saves and loads use the original');
            return;
        }
        JsonEx.stringify = newStringify;
        JsonEx.parse = newParse;
        log('JsonEx: saves and loads leave the game\'s objects laid out flat');
    }

    //-------------------------------------------------------------------------
    // FNH_FRAMEPROF=1: where a frame actually goes. Measuring only, nothing is
    // changed in how anything renders.
    //
    // The dungeons carry 328 to 464 events each against 7 on the first outdoor map,
    // and MV updates every event on the map every frame whether or not it is on
    // screen. So the question is whether the dungeons are slow because of map logic,
    // because of the sprites that follow it, or because of drawing - and spikes on a
    // single action are a different thing again, usually one frame's worth of
    // loading. This separates the three and names what loaded during a long frame.
    //
    // Installed last, from the window load handler, so each probe sits outside the
    // plugins' own aliases and outside section 5. Installed on DOMContentLoaded, as it
    // used to be, the events probe was replaced by 5c and read 0.0 forever, the light
    // probe looked for Lightmask, which TerraxLighting keeps private, and map= and
    // sprites= missed the plugin work wrapped around them.
    //
    // Logic costs are per logic step and render is per drawn frame, so the budget line
    // reads directly: two steps and one render have to fit 33.3 ms for 30 fps.
    //-------------------------------------------------------------------------
    function installFrameProfiler() {
        var acc = { scene: 0, map: 0, events: 0, interp: 0, sprites: 0, render: 0, refresh: 0, text: 0, player: 0, windows: 0 };
        var prev = { scene: 0, map: 0, sprites: 0, render: 0, text: 0 };
        var loads = [];
        var frames = 0, slow = 0, drawn = 0, refreshCalls = 0, offscreenPct = 0, texts = 0;

        // Everything here is measured once per frame or per step. Wrapping
        // Game_Event.update or Sprite_Character.update instead would mean 666 timer
        // calls a frame on a map with 333 events, which costs more than the thing
        // being measured.
        function wrap(obj, name, slot) {
            if (!obj || !obj[name]) return;
            var orig = obj[name];
            obj[name] = function () {
                var t0 = performance.now();
                var r = orig.apply(this, arguments);
                acc[slot] += performance.now() - t0;
                return r;
            };
        }
        if (typeof Game_Map !== 'undefined') {
            wrap(Game_Map.prototype, 'update', 'map');
            wrap(Game_Map.prototype, 'updateEvents', 'events');
            wrap(Game_Map.prototype, 'updateInterpreter', 'interp');
            // Calls the throttle in 5d turned away cost nothing, so the time is the
            // time of the refreshes that ran.
            var _refresh = Game_Map.prototype.refresh;
            Game_Map.prototype.refresh = function () {
                refreshCalls++;
                var t0 = performance.now();
                var r = _refresh.apply(this, arguments);
                acc.refresh += performance.now() - t0;
                return r;
            };
        }
        if (typeof Spriteset_Map !== 'undefined') wrap(Spriteset_Map.prototype, 'update', 'sprites');
        if (typeof Game_Player !== 'undefined') wrap(Game_Player.prototype, 'update', 'player');
        if (typeof WindowLayer !== 'undefined') wrap(WindowLayer.prototype, 'update', 'windows');
        // A whole logic step of whatever scene is up: map, sprites and windows on
        // the map, and all of a battle, where the map counters above stay at 0.
        if (typeof SceneManager !== 'undefined') wrap(SceneManager, 'updateScene', 'scene');
        // Text is drawn into canvases on the CPU and uploaded at the next render;
        // window refreshes in menus and battles are mostly this.
        if (typeof Bitmap !== 'undefined' && Bitmap.prototype.drawText) {
            var _profText = Bitmap.prototype.drawText;
            Bitmap.prototype.drawText = function () {
                texts++;
                var t0 = performance.now();
                var r = _profText.apply(this, arguments);
                acc.text += performance.now() - t0;
                return r;
            };
        }
        // MV skips the render after one that took 15 ms or more, so count the frames
        // that were drawn, not the ones asked for.
        var _render = Graphics.render;
        Graphics.render = function () {
            var t0 = performance.now();
            var r = _render.apply(this, arguments);
            acc.render += performance.now() - t0;
            if (this._rendered) drawn++;
            return r;
        };

        if (typeof ImageManager !== 'undefined' && ImageManager.loadNormalBitmap) {
            var _loadBmp = ImageManager.loadNormalBitmap;
            ImageManager.loadNormalBitmap = function (path, hue) {
                var cached = this._imageCache && this._imageCache.get && this._imageCache.get(path + ':' + hue);
                if (!cached && loads.length < 12) loads.push('img ' + path.split('/').slice(-2).join('/'));
                return _loadBmp.apply(this, arguments);
            };
        }
        if (typeof AudioManager !== 'undefined' && AudioManager.playSe) {
            var _playSe = AudioManager.playSe;
            AudioManager.playSe = function (se) {
                if (se && se.name && loads.length < 12) loads.push('se ' + se.name);
                return _playSe.apply(this, arguments);
            };
        }

        var mapInfo = function () {
            var sc = SceneManager._scene;
            return (sc && sc.constructor && sc.constructor.name || '?') +
                ' map#' + (($gameMap && $gameMap.mapId && $gameMap.mapId()) || 0) +
                ' events=' + (($gameMap && $gameMap.events && $gameMap.events().length) || 0);
        };
        // Key presses as the page gets them, and how long each waited before its
        // handler ran. Next to gptokeyb's own list in log.txt, this tells a press
        // that never reached the game from one the game was slow to show.
        var keys = 0, keyLag = 0, keyLagMax = 0, blurs = 0;
        document.addEventListener('keydown', function (e) {
            if (e.repeat) return;
            keys++;
            var lag = performance.now() - e.timeStamp;
            if (lag >= 0 && lag < 60000) {
                keyLag += lag;
                if (lag > keyLagMax) keyLagMax = lag;
            }
        }, true);
        window.addEventListener('blur', function () { blurs++; });
        var last = 0, window10 = 0;
        function frameTick() {
            var now = performance.now();
            var dt = now - last;
            last = now;
            frames++;

            // Deltas, not totals: acc keeps running until the ten second summary.
            var dScene = acc.scene - prev.scene, dMap = acc.map - prev.map, dSpr = acc.sprites - prev.sprites;
            var dRen = acc.render - prev.render, dText = acc.text - prev.text;
            prev.scene = acc.scene; prev.map = acc.map; prev.sprites = acc.sprites;
            prev.render = acc.render; prev.text = acc.text;

            if (dt > 100) {
                slow++;
                // scene holds map, sprites and text; other is what is outside the
                // game's own update and render (GC, the browser, a blocked thread).
                log('SLOW FRAME ' + dt.toFixed(0) + 'ms  scene=' + dScene.toFixed(0) +
                    ' (map=' + dMap.toFixed(0) + ' sprites=' + dSpr.toFixed(0) + ' text=' + dText.toFixed(0) +
                    ') render=' + dRen.toFixed(0) +
                    '  other=' + Math.max(0, dt - dScene - dRen).toFixed(0) +
                    (loads.length ? '  loaded: ' + loads.join(', ') : '') + '  ' + mapInfo());
            }

            if (now - window10 >= 10000) {
                var secs = (now - window10) / 1000;
                var steps = Math.max(perf.steps, 1), draws = Math.max(drawn, 1);
                var stepMs = acc.scene / steps, renderMs = acc.render / draws;
                log('frame budget over ' + secs.toFixed(0) + 's: ' + (frames / secs).toFixed(1) + ' fps, ' +
                    (drawn / secs).toFixed(1) + ' drawn, ' + (perf.steps / secs).toFixed(1) + ' steps/s' +
                    '  per step: scene=' + stepMs.toFixed(1) + 'ms' +
                    ' map=' + (acc.map / steps).toFixed(1) + 'ms' +
                    ' (events=' + (acc.events / steps).toFixed(1) + ' interp=' + (acc.interp / steps).toFixed(1) +
                    ' refresh=' + (acc.refresh / steps).toFixed(1) + ')' +
                    ' sprites=' + (acc.sprites / steps).toFixed(1) + 'ms' +
                    ' (light=' + (perf.lightMs / steps).toFixed(1) + ')' +
                    ' player=' + (acc.player / steps).toFixed(1) + ' windows=' + (acc.windows / steps).toFixed(1) +
                    ' text=' + (acc.text / steps).toFixed(1) + 'ms (' + (texts / secs).toFixed(0) + ' draws/s)' +
                    '  per drawn frame: render=' + renderMs.toFixed(1) + 'ms' +
                    '  30fps needs 2x' + stepMs.toFixed(1) + '+' + renderMs.toFixed(1) + '=' +
                    (2 * stepMs + renderMs).toFixed(1) + '<=33.3' +
                    '  [' + (perf.frames ? (perf.steps / perf.frames).toFixed(2) : '?') + ' steps/frame' +
                    ' culled=' + (perf.seenEv ? Math.round(perf.culledEv / perf.seenEv * 100) : 0) + '%' +
                    ' (' + offscreenPct + '% offscreen) sprites=' + perf.culledSpr +
                    ' refreshes=' + Math.max(0, refreshCalls - perf.refreshSkipped) + '/' + refreshCalls +
                    ' staleStarts=' + perf.staleStarts + ' scriptsSkipped/step=' + (perf.scriptsSkipped / steps).toFixed(0) +
                    ' lightSkipped=' + perf.lightSkipped +
                    ' lightSame=' + perf.lightSame +
                    ' lightWrites=' + perf.lightWrites + ']' +
                    '  slowframes=' + slow + '  ' + mapInfo() +
                    '  keys=' + keys + ' lag=' + (keys ? keyLag / keys : 0).toFixed(0) + '/' + keyLagMax.toFixed(0) + 'ms' +
                    ' focus=' + (document.hasFocus() ? 1 : 0) + (blurs ? ' blurs=' + blurs : '') +
                    (document.visibilityState !== 'visible' ? ' ' + document.visibilityState : '') +
                    (performance.memory ? ' heap=' + Math.round(performance.memory.usedJSHeapSize / 1048576) + 'MB' : ''));
                keys = keyLag = keyLagMax = blurs = 0;
                // Which reason kept each event that was not skipped. If anything but
                // screen is large, the whitelist is doing real work and is not just
                // a position test.
                if (perf.keep) {
                    log('  kept: ' + Object.keys(perf.keep).map(function (k) {
                        return k + '=' + perf.keep[k];
                    }).join(' '));
                    Object.keys(perf.keep).forEach(function (k) { perf.keep[k] = 0; });
                }
                perf.steps = perf.frames = 0;
                perf.culledEv = perf.seenEv = perf.culledSpr = perf.refreshSkipped = 0;
                perf.lightMs = perf.lightSkipped = perf.lightSame = perf.lightWrites = perf.staleStarts = perf.scriptsSkipped = 0;
                // Sampled once per window rather than per sprite per frame.
                try {
                    var evs = ($gameMap && $gameMap.events && $gameMap.events()) || [];
                    var off = 0;
                    for (var k = 0; k < evs.length; k++) {
                        if (evs[k].isNearTheScreen && !evs[k].isNearTheScreen()) off++;
                    }
                    offscreenPct = Math.round(off / Math.max(evs.length, 1) * 100);
                } catch (e) { offscreenPct = -1; }
                Object.keys(acc).forEach(function (k) { acc[k] = 0; });
                Object.keys(prev).forEach(function (k) { prev[k] = 0; });
                frames = 0; slow = 0; drawn = 0; refreshCalls = 0; texts = 0; window10 = now;
            }
            loads.length = 0;
            requestAnimationFrame(frameTick);
        }
        // Not straight away: SceneManager.run comes next in this same load event, and
        // the FPSMeter it creates passes a setTimeout id to cancelAnimationFrame when
        // it hides itself. That id is 1, and so was this loop's first frame, so the
        // profiler was cancelled at every boot and never logged a line.
        setTimeout(function () {
            last = window10 = performance.now();
            requestAnimationFrame(frameTick);
        }, 0);
        log('frame profiler on');
    }
})();

// R36S: input comes from gptokeyb only. MV also read the pad through the browser,
// so every press counted twice (A and Y both opened the menu).
;(function () { try { Object.defineProperty(Navigator.prototype, 'getGamepads',
  { value: function () { return []; }, configurable: true }); } catch (e) {} })();
