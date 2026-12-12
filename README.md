# Spindle

A node-based [CDP8](https://github.com/ComposersDesktop/CDP8) (Composers Desktop Project) processor that lives **inside the DAW**: a VST3 with **ARA2**, used as a **Region FX** in Cakewalk. Patch CDP processes into a graph per clip, keep the results beat-locked to the project tempo, link clips to each other (morph, cross-synthesis, convolution, follow another clip's melody), and every edit re-renders the clip in the background.

Its instrument twin, **Spindle Synthside** (VSTi), runs the same graphs from MIDI: a note bank you play live (mod wheel crossfades rendered layers) or a captured phrase rendered as one piece and locked to the timeline. Clips and synths link to each other both ways.

```
prototype/   the browser prototype (Spindle running in "Fakewalk", a fake Cakewalk); open prototype/index.html
plugin/      the two VST3s: Spindle (ARA2 Region FX) and Spindle Synthside (instrument); JUCE 8, QuickJS, native CDP8
```

## How the plug-in is built

The prototype's JavaScript is the plug-in's engine, unchanged:

| Layer | Where | What |
|---|---|---|
| CDP specs, graph renderer, tempo guardrails, linking | `prototype/spindle/engine/specs.js`, `core/core.js`, `plugin.js` | the exact same files the browser prototype runs |
| JS runtime | `plugin/js/runtime.js` + `plugin/src/JsCore.*` | QuickJS on a background thread; gives the JS a host (clips, tempo map, audio reads) and timers |
| CDP | `plugin/src/CdpRunner.*`, `ChildProcessRunner.*` | runs the real CDP8 programs as processes, with the command lines from `specs.js` |
| ARA | `plugin/src/Document.*`, `PlaybackRenderer.*` | one document per project: syncs clips and tempo to the JS core, reads clip audio, plays renders, saves every clip's graph in the project |
| Synthside | `plugin/src/SynthProcessor.*`, `SynthEngine.*` | the prototype's Instrument in its own JS core; the real-time side (bank voices, layer crossfade, capture, phrase playback, CC learn, live stage) in C++ |
| Links | `plugin/src/LinkHub.*` | the two plug-ins are separate binaries, so they share clips/synths (notes + dry/processed audio) through a per-host folder in %TEMP% |
| Editor | `plugin/src/WebPanel.*`, `Editor.*`, `SynthEditor.*`, `plugin/web/` | the prototype's editor (`ui.js`) in a WebView2 window, connected through `bridge.js` |

So a new CDP process added to `specs.js` shows up in both the prototype and the plug-in.

## Getting the plug-in

Every push builds it on GitHub Actions. Under **Actions → latest run → Artifacts**, download **Spindle-Windows-VST3**: it contains `Spindle.vst3` and `Spindle Synthside.vst3` (CDP8 bundled inside each) and `INSTALL.txt`.

## Building it yourself

```
nuget install Microsoft.Web.WebView2 -OutputDirectory %TEMP%\nuget
cmake -S plugin -B build -A x64 -DJUCE_WEBVIEW2_PACKAGE_LOCATION=%TEMP%\nuget
cmake --build build --config Release --target Spindle_VST3 SpindleSynthside_VST3
```

JUCE 8, the ARA SDK and QuickJS are downloaded automatically. A headless test of the engine:

```
cmake --build build --config Release --target SpindleCoreTest
python plugin/tests/make_test_wav.py test.wav
build/SpindleCoreTest_artefacts/Release/SpindleCoreTest <CDP folder> test.wav renders
build/SpindleSynthTest_artefacts/Release/SpindleSynthTest <CDP folder> test.wav synth-renders
build/SpindleHostSmoke_artefacts/Release/SpindleHostSmoke "<...>/Spindle Synthside.vst3" "<...>/Spindle.vst3"
```

## Licences

- CDP8: LGPL-2.1 (programs bundled unmodified, run as separate processes)
- JUCE 8: AGPLv3 or a JUCE licence
- ARA SDK: Apache-2.0
- QuickJS-ng: MIT
- VST3 SDK (via JUCE): MIT
