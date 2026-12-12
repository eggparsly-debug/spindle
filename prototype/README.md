# Spindle (working name), stage 1 browser prototype

A node-based CDP plugin that syncs to the DAW. It runs here inside **Fakewalk**, a fake host. Open `index.html` in Chrome. It works offline from a local folder.

## Folder layout

```
index.html                 wires host + plugin together, builds the demo session
fakewalk/                  REUSABLE fake DAW. See HOST_API.md. Delete it to sever.
  fakewalk.js / .css / HOST_API.md
spindle/
  cdp/*.js                 real CDP8 program families compiled to WebAssembly (loaded on first use)
  cdp/manifest.js          which families this build ships
  engine/specs.js          every Spindle node, 1:1 with a CDP command line (program, mode, params in order)
  engine/engine.js         THE CDP SLOT: runs those command lines on CDP8 in a Web Worker
  engine/cdp-js.js         stage-1 JS ports, now only a fallback for programs not shipped
tools/
  patch-cdp8.py            the one compatibility fix CDP8 needs for Emscripten
  build-cdp-wasm.sh        builds all of CDP8 to WebAssembly (~205 programs)
  package-cdp.js           wraps the families Spindle uses into spindle/cdp/
  core/core.js             graph -> jobs, lanes -> breakpoint files, tempo guardrails, cache
  plugin.js                Region FX + Instrument, shared ARA document controller
  ui.js / spindle.css      editor
```

Dependencies only point downward: `ui → plugin → core → engine`. Nothing below `plugin.js` knows about any host.

## What's in it

- **Region FX (ARA-style):** right-click a clip → Region FX ▸ Spindle. The clip can play the processed render, the dry audio, or nothing (source only).
- **Linked clips:** a *Linked clip* node reads any other clip that has Spindle on it, dry or processed. When that clip changes, everything linked to it re-renders.
- **Tempo guardrails per node:** Free, Fit to input, Snap to grid, Per-slice (grid), Beat-lock (transients). Each can fit with a spectral stretch (keeps pitch) or tape speed (pitch moves).
- **Lanes:** every parameter that CDP allows to vary over time can be Fixed, an Envelope, a Sequence (a note maps to a value; for pitch parameters it maps directly to semitones or Hz), or, on the instrument, recorded CC. All of these turn into real CDP `.brk` files.
- **Instrument, mode 1 (note bank):** keys are pre-rendered through the graph, with one set per mod-wheel layer. The wheel crossfades between layers live.
- **Instrument, mode 3 (phrase):** arm Capture, play a pass, stop. The whole phrase is rendered and played back locked to the timeline, and CCs you moved become lanes.
- **Live stage:** filter and drive run after the render with no re-render needed. You can MIDI-learn the knobs.

## CDP8 inside Spindle (stage 2, done)

Every node runs the real CDP8 program with exactly the command line shown in its *CDP command line* box, inside a Web Worker, with a fresh instance per command because CDP programs keep global state between runs. Spectral nodes are wrapped in `pvoc anal` and `pvoc synth`, the same way SoundThread does it. CDP programs that only accept mono files get the stereo split, run once per channel and recombined. Breakpoint lanes become real `.brk` files.

Shipped families: blur, combine, distort, envel, envspeak, extend, filter, focus, formants, hilite, modify, morph, pitch, pvoc, repitch, spec, specfnu, specross, strange, stretch, submix, synth (9.6 MB in total; each loads the first time a node needs it). The full build has about 205 programs. To ship more, run `node tools/package-cdp.js <CDP8>/NewRelease spindle/cdp <family>...` and add specs.

Rebuilding from scratch: install emsdk, clone CDP8, then run `tools/build-cdp-wasm.sh path/to/CDP8` followed by `node tools/package-cdp.js path/to/CDP8/NewRelease spindle/cdp`.

## Phase 1 effects

Distort (repeat, repeat2, reverse, average, omit, interpolate, multiply, divide, fractal, replace, delete, reform ×8 modes, interact ×2) · Granular (brassage modes 1, 2, 5, 6) · Pitch & time (tape speed, accelerate, vibrato, reverse, stack) · Radical (shred, scrub, bit crush, ring mod, cross mod) · Delay (delay, modulated delay, stadium echo) · Filter (low/high pass, filter bank ×6 modes) · Extend (zigzag, loop, scramble, drunk walk, back to back, doublets) · Envelope (replace envelope, syllables ×7 modes) · Spectral (blur, stretch, morph) · Mix (balance). Where a node matches a SoundThread node, its spec records the SoundThread id (`st`), so threads can later be imported.

## Phase 2 effects: the spectral toolbox

All of these run on CDP's phase vocoder (`pvoc anal`, then the program, then `pvoc synth`).

- **Blur:** average, chorus (7 modes), thin randomly, noise, suppress loudest, drunk walk, spread peaks
- **Focus:** accumulate, exaggerate, focus, fold, stepped freeze (steps in beats), freeze window, spectral gain
- **Strange:** frequency shift (5 modes), glissando (Shepard, inharmonic, self), waver, spectral invert, stretch spectrum
- **Pitch:** spectral transpose, transpose keeping formants, **tune** (pull partials onto chosen pitches)
- **Highlight:** trace, arpeggiate spectrum (8 modes), pluck
- **Combine (2 inputs):** cross, difference, max, mean (8 modes), sum, interleave, morph bridge (6 modes), formant vocode, partial cross (specross)
- **Formants (specfnu):** narrow, squeeze, invert, rotate, negative, octave, transpose, frequency shift and respace under formants, pitch invert, pitch exaggerate, **pitch quantise**, pitch randomise, randomise partials, sine speech

**Note fields:** Tune, Pitch Quantise, Pitch Randomise and Sine Speech take a set of pitches. Type them (`A2 E3 A3 C#4` or MIDI numbers), or follow a Spindle synth. Pitch Quantise writes CDP's time-varying `#THF` pitch field from the synth's chords, so the sound follows the harmony as it changes.

The pitch-tracking formant tools need a pitched input (a voice, synth or pad). On drums CDP reports "No valid pitch found", and Spindle says so in plain words.

Beat-lock keeps Spindle's own transient detector: CDP's `onset` needs multichannel files and `retime` only works on silence-separated events.

## Phase 3 effects: voice grains, textures, note-driven tools, pitch-to-MIDI

79 more node modes, all real CDP8 programs running 1:1. Tested in the browser on the demo clips.

- **PSOW (voice grains):** stretch, duplicate, delete, transpose, features, sustain, space, impose, interleave, and the pulse synth. CDP tracks the pitch first (`repitch getpitch`), so these tools need one pitched voice. A chord pad returns a plain-language error.
- **Formants put:** imposes one sound's formants on another (two inputs).
- **Textures:** simple, grouped, timed, motifs, decorated. Notes for a texture can be typed, or followed from a synth or an extracted melody.
- **Grain family:** reorder, rerhythm, reverse, repitch, timewarp, omit, duplicate, align. These need separate attacks, so use drums, plucks or speech.
- **Extend:** iterate, freeze, sequence (play notes) and repetitions.
- **Release 8:** hover, wrappage, shrink, glisten, tremolo, packet, spike, distshift, distrep, distmore (double, segszig, segsbkwd, bright), newdelay, iterfof, cantor.
- **New parameter rows:**
  - note lists, with a "one every N beats" step and a root note;
  - number lists and code strings;
  - head/tail marks, taken from detected hits or from the beat grid.
- **Follow notes:** every pitch set, note list, texture and lane can follow a Spindle synth's phrase or a clip's extracted melody.

### Pitch-to-MIDI
Select a clip's **Input** node and tap **Extract melody**. CDP's pitch tracker reads the clip, then Spindle smooths the result, cuts it into notes and sets velocities from the loudness. The melody can then:
- drive any "Follow notes" option, in this Spindle or in any other one;
- become a real MIDI clip on a new instrument track (**Make MIDI clip**, through `host.ext.createMidiClip`, which exists only in Fakewalk).

Known limits:
- It works best on one voice or line at a time.
- CDP's text pitch track is coarse, about 8 points per second, so very fast runs can merge together.
- `spike` lists `-m`/`-d` in its usage text, but this build rejects them, so they are left out.

## Phase 4 effects: space, filters, envelopes, rhythm, spectral finishing

45 more nodes (90 modes), all real CDP8 programs. Every mode renders in Node, and the browser run on the demo clips passes too, apart from the input limits below.

- **Delay & space:**
  - stereo space (pan, mirror, narrow), shudder, spin (stereo rotation with doppler);
  - tap delay, with taps spaced in beats and panned left/right;
  - cascade echoes and a phaser;
  - convolve, which uses clip B as an impulse response.
- **Filters:**
  - shelf and band EQ, a moving filter (follow notes and the filter sings the melody), and a sweep filter;
  - **Resonant Chords** (varibank): tuned resonators that change chord with a Spindle synth or an extracted melody;
  - **Random Filter Bank** (CDP's filtrage rolls the bank, then varibank plays the sound through it);
  - an iterated filter.
- **Envelope & dynamics:**
  - swell, attack boost (its gain is kept below clipping automatically), fade in/out, curtail, exponential decay;
  - **Peak Chop**, which replays the peaks at "one every N beats" and so stays in project tempo;
  - tremolo after peak, gate, flatten, constrict silence, quirk;
  - clip, with its level set as a fraction of the input's peak.
- **Rhythm:** bounce, **Hit Repeater** (every Nth transient stutters on a beat-spaced delay), stutter (cut at hits or on the grid), waveset scramble (10 orderings), sorter, verges, splinter, and **Motor** (inner and outer pulses set in beats).
- **Spectral:** shuffle windows, squeeze, remove note, upper blur (caltrain), super sustain, clean stretch, **Tune to Chords** (tunevary, which can follow notes), auto-tune, spectral twin, and **Denoise** (B is the noise print).
- **Combine:** crossfade and merge.

### How the engine handles these programs
- `inChans`: some programs insist on mono or stereo, so the engine converts the input.
- `match`: B is matched to A's channel count, and trimmed to A's length where the program needs that.
- `maxA` / `maxB`: input length caps, because CDP's convolve is direct (sample by sample) and filter iterated holds the whole source in one buffer.
- `padEnd`: sorter gets a little padding at the end to work round a CDP end-of-file bug.
- New units:
  - `permin` and `hzbeats`: rates entered in beats;
  - `peakrel`: a value relative to the input's peak;
  - `indur`: the input's length;
  - `gen`: data files Spindle writes from the node's own settings (tap lists, repeat lists);
  - `marklist` with `single`: plain cut points;
  - note-file formats for varibank, tunevary and filter iterated.

### Input limits
- Splinter modes 1 and 2 need a tonal spot to target, so its default is mode 4.
- The voice-grain (PSOW) and pitch-tracking tools still need one pitched voice.

## UI pass (before the VST)
- The Add menu has group chips (All, Recent, Distort, Rhythm…) on top of search. Recently used nodes are kept per browser.
- The vague "Release 8" group is gone; those nodes now sit with their families (Granular, Rhythm, Spectral, Envelope, Grain, Pitch).
- Each animatable parameter shows a small "∿ move" button. The Fixed / Envelope / Sequence / Follow notes bar opens only when you tap it, or when the parameter is already moving, so the inspector is about half as long.
- Terse CDP names get readable labels (e.g. silprop → "silence share", pkwidth → "peak width"). The CDP name stays in small print under each label.
- On phones (≤430 px wide), the transport bar fits without clipping the Arrange/Plugin button.

## Stage 3: the real plugin

The real plugin keeps `specs.js`, `core.js` and the graph/state format, ported to C++ in JUCE with the ARA SDK. `plugin.js` is the reference for the ARA document controller, the playback renderer and the instrument voice logic.
