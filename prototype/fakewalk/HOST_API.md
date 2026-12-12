# Fakewalk host API

Fakewalk is a fake DAW for testing plugin prototypes in the browser. A plugin only ever touches the objects described here. They map one-to-one onto what a real VST3 + ARA 2 host gives you, so the plugin's own code can move to JUCE with only a thin adapter in between.

## Using it in a project

```html
<link rel="stylesheet" href="fakewalk/fakewalk.css">
<script src="fakewalk/fakewalk.js"></script>
<script src="your-plugin.js"></script>
<script>
  Fakewalk.registerPlugin(YourPlugin);
  const app = Fakewalk.mount(document.getElementById('host'), { title: 'Fakewalk' });
</script>
```

To remove it, delete those lines. Nothing in the plugin should reference `Fakewalk` or `app`.

## Controls (mobile-first)

The page scrolls vertically: a sticky transport bar, then the arrange view (drag the grip under it to resize), then the plugin dock, which is at least one screen tall. **Full screen** in the dock header hides the arrange view, and the **Plugin / Arrange** button in the bar switches between the two.

| Gesture | Arrange view |
|---|---|
| Tap | select a clip or track |
| Double-tap a clip | its sheet: add, open (normal or full screen) or remove Region FX, rename, split at the playhead, duplicate, loop it, delete |
| Double-tap a track name | its sheet: volume, pan, mute, solo, arm, instrument, colour, move, delete |
| Double-tap an empty instrument lane | new 1-bar MIDI clip, opened in the piano roll |
| Drag empty space | scroll both ways |
| Pinch | zoom |
| Long-press a clip, then drag | move it (a clip that's already selected drags straight away; it can move across tracks of the same kind) |
| Drag the yellow bar on a selected clip | resize |
| Ruler: drag / long-press then drag / double-tap | scrub / set the loop / loop on or off |
| ≡ grip on a track | drag to reorder |
| ↶ | undo clip edits and track moves |

The **♪** button opens the keyboard drawer, which has multi-touch keys with glissando, velocity set by how far down the key you touch, a mod-wheel strip, octave buttons and four CC sliders. **Piano roll:** tap to add a note, drag a note to move it, drag its right end to change its length, double-tap a note to delete it, drag empty space to scroll. Desktop still works: right-click opens the sheets, Space plays, Ctrl+Z undoes, Ctrl+wheel zooms.

## Plugin descriptor

```js
{
  id: 'myplugin', name: 'My Plugin',
  kinds: ['regionfx', 'instrument'],          // what the host may create
  createDocController(araApi) -> any,         // optional, once per project (ARA document controller)
  createInstance(host, { kind, docController, regionId?, trackId? }) -> instance
}
```

## Instance

| Method | When the host calls it | Real-plugin equivalent |
|---|---|---|
| `prepare({sampleRate, maxBlock})` | right after creation | `prepareToPlay` |
| `process({out:[L,R], frames, sec, playing, midi})` | every audio block. **Add** into `out`. `midi` is `[{frame, data:[status,d1,d2]}]`, sorted | `processBlock` |
| `bindRegion(region)` | Region FX only: which clip this instance renders | ARA playback region assignment |
| `tailSec()` | Region FX: how long after the clip end to keep calling `process` | `getTailLengthSeconds` |
| `status()` → `{text, progress}` | host draws it on the clip badge | (host-specific) |
| `openEditor(el)` / `closeEditor()` | the dock opens or closes | `createEditor` |
| `getState()` / `setState(obj)` | save and load | `get/setStateInformation` |
| `dispose()` | removed | destructor |

## `host` (passed to `createInstance`)

```js
host.sampleRate
host.time.beatToSec(b) / secToBeat(s) / tempoAt(b) / timeSig() -> {num, den}   // tempo map aware
host.transport() -> { playing, recording, sec, beat }
host.channelInfo() -> { name, color } | null   // the track this instance sits on (VST3 IInfoListener)
host.ara.regions()            // every clip with THIS plugin on it
host.ara.region(id)           // { id, name, trackName, color, sourceId, offsetSec, durationSec, startSec, startBeat }
host.ara.source(id)           // { id, name, sampleRate, channelCount, durationSec }
host.ara.read(sourceId, startSec, durSec) -> { sr, channels: Float32Array[] }   // a copy
host.ara.on(fn)               // events: {type:'regions'} | {type:'region', regionId} | {type:'tempo'}
host.docController            // the object your createDocController returned
host.redraw()                 // ask the host to repaint badges
host.ext.bounceToClip(regionId, audio, name)   // NON-STANDARD: Fakewalk only, guard for it
host.ext.createMidiClip(regionId, notes, name) // NON-STANDARD: new instrument track + MIDI clip lined up with the clip (notes: beat,len,pitch,vel)
host.ext.notify(msg)                           // NON-STANDARD
```

## What's honest and what isn't

- **Honest:** Region FX instances can only see clips that have the same plugin on them. MIDI arrives only as blocks play, so a plugin can't peek ahead in a MIDI clip. Tempo and time signature come only through `host.time`.
- **Not real:** audio runs on a `ScriptProcessorNode` on the main thread (it works from `file://` offline). Real hosts run `process` on a realtime thread, so don't allocate or touch the DOM in it in the final plugin. `host.ext.*` doesn't exist in real hosts.
- The screen stays awake while playing (Wake Lock), where the browser allows it.
- Web MIDI works when the page is opened as a local file in Chrome. Embedded previews may block it. QWERTY keys (A–L, Z/X for octave), the on-screen keys, the mod wheel and the CC knobs always work.
