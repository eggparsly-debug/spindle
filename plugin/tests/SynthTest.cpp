// Headless test of Spindle Synthside: the Instrument running in a JS core (QuickJS + native CDP8),
// feeding the real-time SynthEngine exactly as the plug-in does; plus the link between a synth
// and a Region FX core (two cores, two LinkHubs, the shared link folder).
//
//   spindle-synth-test <cdp folder> <input.wav> <output folder>
#include <juce_core/juce_core.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "JsCore.h"
#include "LinkHub.h"
#include "SynthEngine.h"
#include "Scripts.h"
#include <iostream>

using namespace spindle;

static juce::String now() { return juce::String (juce::Time::getMillisecondCounter() % 100000); }

struct SynthHost : JsCore::Host
{
    SynthEngine& engine;
    juce::WaitableEvent changed;
    std::atomic<int> banks { 0 }, phrases { 0 };
    juce::CriticalSection lock; juce::String status, state;
    explicit SynthHost (SynthEngine& e) : engine (e) {}
    AudioPtr readAudio (const juce::String&, double, double) override { return {}; }
    void published (const Published& p) override
    {
        if (p.settings.isNotEmpty()) engine.setSettings (SynthSettings::fromJson (p.settings));
        if (p.render || p.clear) { engine.setPhrase (p.render); if (p.render) ++phrases; }
        changed.signal();
    }
    void publishedBank (const juce::String&, BankPtr b) override { engine.setBank (b); ++banks; changed.signal(); }
    void statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double) override
    {
        { const juce::ScopedLock sl (lock); status = cls + "|" + text; }
        std::cout << "  " << now() << " [" << id << "] " << cls << ": " << text << std::endl; changed.signal();
    }
    void stateChanged (const juce::String&, const juce::String& j) override { const juce::ScopedLock sl (lock); state = j; }
    void jsEvent (const juce::String&) override {}
    void log (const juce::String& t) override { std::cout << "  " << now() << " synth log " << t << std::endl; }
};

struct FxHost : JsCore::Host
{
    AudioPtr clip; juce::WaitableEvent changed; juce::CriticalSection lock; std::map<juce::String, AudioPtr> renders;
    AudioPtr readAudio (const juce::String&, double off, double dur) override
    {
        auto a = std::make_shared<Audio>(); a->sampleRate = clip->sampleRate;
        auto s0 = (int) std::round (off * clip->sampleRate), n = juce::jmin (clip->buffer.getNumSamples() - s0, (int) std::round (dur * clip->sampleRate));
        a->buffer.setSize (clip->buffer.getNumChannels(), juce::jmax (0, n));
        for (int c = 0; c < clip->buffer.getNumChannels(); ++c) a->buffer.copyFrom (c, 0, clip->buffer, c, s0, n);
        return a;
    }
    void published (const Published& p) override { if (p.render) { const juce::ScopedLock sl (lock); renders[p.regionId] = p.render; } changed.signal(); }
    void statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double) override { std::cout << "  " << now() << " [" << id << "] " << cls << ": " << text << std::endl; changed.signal(); }
    void stateChanged (const juce::String&, const juce::String&) override {}
    void jsEvent (const juce::String&) override {}
    void log (const juce::String& t) override { std::cout << "  " << now() << " fx log " << t << std::endl; }
};

static AudioPtr loadWav (const juce::File& f)
{
    juce::AudioFormatManager fm; fm.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> r (fm.createReaderFor (f));
    if (! r) return {};
    auto a = std::make_shared<Audio>(); a->sampleRate = r->sampleRate;
    a->buffer.setSize ((int) r->numChannels, (int) r->lengthInSamples);
    r->read (&a->buffer, 0, (int) r->lengthInSamples, 0, true, true);
    return a;
}

static bool waitFor (const std::function<bool()>& ok, int ms, juce::WaitableEvent& ev)
{
    auto t0 = juce::Time::getMillisecondCounter();
    while (juce::Time::getMillisecondCounter() - t0 < (juce::uint32) ms) { if (ok()) return true; ev.wait (100); }
    return ok();
}

/** run the engine for `seconds`, playing or not, with some MIDI at the start; returns the rms */
static float play (SynthEngine& e, double seconds, bool playing, double& ppq, juce::MidiBuffer first, juce::AudioBuffer<float>* keep = nullptr)
{
    const int block = 512; const double sr = 48000, bpm = 120;
    juce::AudioBuffer<float> buf (2, block); double sum = 0; int64_t n = 0;
    if (keep) keep->setSize (2, (int) (seconds * sr) + block);
    for (int done = 0; done < seconds * sr; done += block)
    {
        SynthEngine::Position pos; pos.playing = playing; pos.ppq = ppq; pos.bpm = bpm;
        juce::MidiBuffer m; if (done == 0) m = first;
        e.process (buf, m, pos);
        for (int c = 0; c < 2; ++c) for (int i = 0; i < block; ++i) { auto x = buf.getSample (c, i); sum += x * x; ++n; }
        if (keep) for (int c = 0; c < 2; ++c) keep->copyFrom (c, done, buf, c, 0, block);
        if (playing) ppq += block / sr * bpm / 60.0;
    }
    return (float) std::sqrt (sum / juce::jmax ((int64_t) 1, n));
}

static void save (const juce::File& f, const juce::AudioBuffer<float>& b)
{
    Audio a; a.sampleRate = 48000; a.buffer = b; LinkHub::writeWav (f, a);
}

int main (int argc, char** argv)
{
    if (argc < 4) { std::cerr << "usage: spindle-synth-test <cdp folder> <input.wav> <output folder>\n"; return 2; }
    CdpRunner cdp; cdp.setCdpFolder (juce::File (argv[1]));
    std::cout << cdp.describe() << std::endl;
    juce::File outDir (argv[3]); outDir.createDirectory();
    int failures = 0;
    auto check = [&] (bool ok, const juce::String& what) { std::cout << (ok ? "  OK " : "  FAILED ") << what << std::endl; if (! ok) ++failures; };

    SynthEngine engine; engine.prepare (48000, 4096);
    SynthHost sh (engine);
    JsCore synth (sh, cdp, coreScripts(), 48000);
    LinkHub synthHub ("synth-test", [&synth] (const juce::String& l) { synth.post ([&synth, l] { synth.invoke ("setLinks", { l }); }); });
    synth.links = &synthHub;
    for (int i = 0; i < 200 && ! synth.isReady() && synth.getStartupError().isEmpty(); ++i) juce::Thread::sleep (20);
    if (! synth.isReady()) { std::cerr << "core failed: " << synth.getStartupError() << "\n"; return 1; }

    // ---- 1. note bank: a small one, so the test is quick
    std::cout << "== note bank" << std::endl;
    auto uid = synth.call ([&] {
        synth.invoke ("setTempo", { "{\"map\":[{\"beat\":0,\"bpm\":120}],\"num\":4,\"den\":4}" });
        return synth.invoke ("initSynth", { "" });
    });
    check (uid.startsWith ("syn-"), "instrument created: " + uid);
    synth.post ([&] {
        auto st = juce::JSON::parse (synth.invoke ("getState", { uid }));
        auto* b = st["bank"].getDynamicObject(); b->setProperty ("lo", 60); b->setProperty ("hi", 72); b->setProperty ("step", 6); b->setProperty ("layers", 2); b->setProperty ("noteBeats", 1);
        synth.invoke ("setState", { uid, juce::JSON::toString (st, true) });
    });
    double ppq = 0;
    { // the dry saw plays straight away, before the bank exists
        juce::MidiBuffer m; m.addEvent (juce::MidiMessage::noteOn (1, 64, (juce::uint8) 100), 0);
        auto rms = play (engine, 0.3, false, ppq, m);
        juce::MidiBuffer off; off.addEvent (juce::MidiMessage::noteOff (1, 64), 0); play (engine, 0.5, false, ppq, off);
        check (rms > 0.01f, "dry fallback sounds while the bank builds (rms " + juce::String (rms, 3) + ")");
    }
    auto t0 = juce::Time::getMillisecondCounter();
    // the first bank (default range) is replaced by the small one; wait for a bank with 3 keys
    bool gotBank = waitFor ([&] { const juce::ScopedLock sl (sh.lock); return sh.status.startsWith ("ok|bank ready · 3 notes"); }, 120000, sh.changed);
    check (gotBank, "bank built in " + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms");
    juce::Thread::sleep (100);
    {
        juce::AudioBuffer<float> rec;
        juce::MidiBuffer m; m.addEvent (juce::MidiMessage::noteOn (1, 62, (juce::uint8) 110), 0);
        auto rms = play (engine, 0.2, false, ppq, m, &rec);
        save (outDir.getChildFile ("bank-note.wav"), rec);
        check (rms > 0.01f, "bank voice plays (rms " + juce::String (rms, 3) + ")");
        juce::MidiBuffer wheel; wheel.addEvent (juce::MidiMessage::controllerEvent (1, 1, 127), 0);
        auto rms2 = play (engine, 0.15, false, ppq, wheel);
        check (std::abs (engine.layerNow.load() - 1.0f) < 1e-6f && rms2 > 0.001f, "mod wheel moves the layer (" + juce::String (engine.layerNow.load()) + ")");
        juce::MidiBuffer off; off.addEvent (juce::MidiMessage::noteOff (1, 62), 0);
        play (engine, 0.6, false, ppq, off);
        auto tail = play (engine, 0.2, false, ppq, {});
        check (tail < 1e-4f, "voice released (rms after " + juce::String (tail, 6) + ")");
    }
    { // CC learn: arm "drive", move CC 20
        synth.post ([&] { synth.invoke ("command", { uid, "{\"cmd\":\"learn\",\"target\":\"drive\"}" }); });
        juce::Thread::sleep (300);
        juce::MidiBuffer m; m.addEvent (juce::MidiMessage::controllerEvent (1, 20, 90), 0);
        play (engine, 0.05, false, ppq, m);
        auto num = engine.learnedCc.exchange (-1);
        check (num == 20 && engine.learnedTarget.load() == 3, "CC learn: CC" + juce::String (num) + " -> " + SynthSettings::targetName (engine.learnedTarget.load()));
        synth.post ([&] { synth.invoke ("learned", { uid, "20", "drive" }); });
        juce::MidiBuffer m2; m2.addEvent (juce::MidiMessage::controllerEvent (1, 20, 64), 0);
        juce::Thread::sleep (300);
        play (engine, 0.05, false, ppq, m2);
        check (std::abs (engine.liveNow[2].load() - 64 / 127.0f) < 1e-4f, "learned CC drives the live stage");
        auto st = synth.call ([&] { return synth.invoke ("getState", { uid }); });
        check (juce::JSON::parse (st)["ccMap"]["20"].toString() == "drive", "ccMap saved in the state");
    }

    outDir.getChildFile ("synth-snapshot-bank.json").replaceWithText (synth.call ([&] { return synth.invoke ("snapshot", { uid }); }));

    // ---- 2. phrase capture + render + timeline playback
    std::cout << "== phrase" << std::endl;
    synth.post ([&] {
        auto st = juce::JSON::parse (synth.invoke ("getState", { uid }));
        st.getDynamicObject()->setProperty ("mode", "phrase");
        st["phrase"].getDynamicObject()->setProperty ("capture", true);
        synth.invoke ("setState", { uid, juce::JSON::toString (st, true) });
    });
    juce::Thread::sleep (400);
    {
        ppq = 4.0;   // play from bar 2
        auto sr = 48000.0;
        juce::MidiBuffer m;
        m.addEvent (juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100), (int) (0.25 * sr));
        m.addEvent (juce::MidiMessage::noteOff (1, 60), (int) (0.5 * sr));
        // play 2 s (4 beats) with notes at +0.5 beat; the engine sees one big MIDI buffer on block 0 only,
        // so split it: feed blocks by hand
        const int block = 512; juce::AudioBuffer<float> buf (2, block);
        for (int done = 0; done < 2.0 * sr; done += block)
        {
            juce::MidiBuffer part;
            for (const auto meta : m) if (meta.samplePosition >= done && meta.samplePosition < done + block) part.addEvent (meta.getMessage(), meta.samplePosition - done);
            if (done == (int) (1.0 * sr) / block * block) part.addEvent (juce::MidiMessage::noteOn (1, 67, (juce::uint8) 90), 0);   // held over Stop
            SynthEngine::Position pos; pos.playing = true; pos.ppq = ppq; pos.bpm = 120;
            engine.process (buf, part, pos); ppq += block / sr * 2.0;
        }
        SynthEngine::Position stop; stop.playing = false; stop.ppq = ppq; engine.process (buf, {}, stop);
        SynthEngine::Capture cap;
        bool got = engine.takeCapture (cap);
        check (got && cap.notes.size() == 2, "capture pass: " + juce::String ((int) cap.notes.size()) + " notes");
        if (got)
        {
            juce::Array<juce::var> notes;
            for (auto& n : cap.notes) { auto* o = new juce::DynamicObject(); o->setProperty ("beat", n.beat); o->setProperty ("len", n.len); o->setProperty ("pitch", n.pitch); o->setProperty ("vel", n.vel); notes.add (juce::var (o)); }
            auto* o = new juce::DynamicObject(); o->setProperty ("notes", notes); o->setProperty ("cc", juce::var (new juce::DynamicObject())); o->setProperty ("endSec", cap.endBeat * 0.5);
            auto json = juce::JSON::toString (juce::var (o), true);
            std::cout << "  captured " << json.removeCharacters (" \n") << std::endl;
            synth.post ([&synth, uid, json] { synth.invoke ("captured", { uid, json }); });
        }
    }
    t0 = juce::Time::getMillisecondCounter();
    bool gotPhrase = waitFor ([&] { return sh.phrases.load() > 0; }, 120000, sh.changed);
    check (gotPhrase, "phrase rendered in " + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms");
    auto st = juce::JSON::parse (synth.call ([&] { return synth.invoke ("getState", { uid }); }));
    check ((double) st["phrase"]["startBeat"] == 4.0 && (double) st["phrase"]["lenBeats"] == 8.0 && ! (bool) st["phrase"]["capture"],
           "phrase quantised to whole bars from bar 2, the note held over Stop ends there (start " + st["phrase"]["startBeat"].toString() + ", len " + st["phrase"]["lenBeats"].toString() + ")");
    juce::Thread::sleep (200);
    {
        juce::AudioBuffer<float> rec;
        ppq = 4.0; auto rms = play (engine, 2.0, true, ppq, {}, &rec);
        save (outDir.getChildFile ("phrase-playback.wav"), rec);
        check (rms > 0.005f, "phrase plays locked to the timeline (rms " + juce::String (rms, 3) + ")");
        ppq = 20.0; auto rms0 = play (engine, 0.5, true, ppq, {});
        check (rms0 < 1e-5f, "silent outside the phrase (rms " + juce::String (rms0, 6) + ")");
        juce::MidiBuffer m; m.addEvent (juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100), 0);
        ppq = 30.0; auto rmsNote = play (engine, 0.3, true, ppq, m);
        check (rmsNote < 1e-5f, "live notes muted while the rendered phrase plays (as the prototype)");
        juce::MidiBuffer off; off.addEvent (juce::MidiMessage::allNotesOff (1), 0); play (engine, 0.1, false, ppq, off);
    }

    // ---- 3. links: a Region FX core (separate "binary") sees the synth, and vice versa
    std::cout << "== links" << std::endl;
    FxHost fh; fh.clip = loadWav (juce::File (argv[2]));
    if (! fh.clip) { std::cerr << "could not read " << argv[2] << "\n"; return 2; }
    JsCore fx (fh, cdp, coreScripts(), 48000);
    LinkHub fxHub ("fx-test", [&fx] (const juce::String& l) { fx.post ([&fx, l] { fx.invoke ("setLinks", { l }); }); });
    fx.links = &fxHub;
    for (int i = 0; i < 200 && ! fx.isReady(); ++i) juce::Thread::sleep (20);
    auto len = fh.clip->buffer.getNumSamples() / fh.clip->sampleRate;
    // a clip whose graph morphs with the synth's phrase (processed take) and follows its notes
    auto fxState = fx.call ([&] { return fx.invoke ("evalJs", { "JSON.stringify((()=>{const C=SpindleCore,g=C.defaultGraph(),s=C.makeNode('source',30,160),m=C.makeNode('combine cross',260,60);"
        "s.source={regionId:'" + uid + "',take:'processed'};const i=g.nodes.find(x=>x.type==='input'),o=g.nodes.find(x=>x.type==='output');"
        "g.nodes=[i,s,m,o];g.edges=[{from:i.id,to:m.id,port:0},{from:s.id,to:m.id,port:1},{from:m.id,to:o.id,port:0}];return {graph:g};})())" }); });
    if (fxState.startsWith ("error")) std::cout << "  " << fxState << std::endl;
    auto regions = "[{\"id\":\"clip-1\",\"name\":\"Vox\",\"trackName\":\"Vocals\",\"sourceId\":\"src1\",\"startSec\":0,\"durationSec\":" + juce::String (len)
                 + ",\"offsetSec\":0,\"startBeat\":0,\"state\":" + juce::JSON::toString (juce::var (fxState)) + "}]";
    fx.post ([&fx, regions] { fx.invoke ("setTempo", { "{\"map\":[{\"beat\":0,\"bpm\":120}],\"num\":4,\"den\":4}" }); fx.invoke ("setRegions", { regions }); });

    bool seen = waitFor ([&] { return fx.call ([&] { return fx.invoke ("snapshot", { "clip-1" }); }).contains (uid); }, 5000, fh.changed);
    check (seen, "Region FX lists the synth as a linked source");
    auto snap = juce::JSON::parse (fx.call ([&] { return fx.invoke ("snapshot", { "clip-1" }); }));
    check (snap["notes"][juce::Identifier (uid)].size() == 2, "synth's phrase notes reach the clip (" + juce::String (snap["notes"][juce::Identifier (uid)].size()) + ")");
    auto probe = juce::JSON::parse (fx.call ([&] { return fx.invoke ("probeSource", { uid, "processed" }); }));
    check ((int) probe["frames"] > 48000 && (double) probe["peak"] > 0.01, "synth's rendered phrase readable from the clip: " + juce::JSON::toString (probe, true));
    t0 = juce::Time::getMillisecondCounter();
    bool fxRendered = waitFor ([&] { const juce::ScopedLock sl (fh.lock); return fh.renders.count ("clip-1") > 0; }, 120000, fh.changed);
    check (fxRendered, "clip rendered with the synth as morph source (" + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms)");
    // and the other way: the synth sees the clip
    bool synthSees = waitFor ([&] { return synth.call ([&] { return synth.invoke ("snapshot", { uid }); }).contains ("clip-1"); }, 5000, sh.changed);
    check (synthSees, "Synthside lists the clip as a linked source");
    auto clipProbe = juce::JSON::parse (synth.call ([&] { return synth.invoke ("probeSource", { "clip-1", "dry" }); }));
    check ((int) clipProbe["frames"] > 0, "clip audio readable from the synth: " + juce::JSON::toString (clipProbe, true));

    // re-render the synth: the clip must re-render too (its morph source changed)
    { const juce::ScopedLock sl (fh.lock); fh.renders.clear(); }
    synth.post ([&] {
        auto s2 = juce::JSON::parse (synth.invoke ("getState", { uid }));
        s2["synth"].getDynamicObject()->setProperty ("wave", 1);
        synth.invoke ("setState", { uid, juce::JSON::toString (s2, true) });
    });
    t0 = juce::Time::getMillisecondCounter();
    bool chain = waitFor ([&] { const juce::ScopedLock sl (fh.lock); return fh.renders.count ("clip-1") > 0; }, 120000, fh.changed);
    check (chain, "synth edit re-renders the linked clip (" + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms)");

    outDir.getChildFile ("synth-snapshot-phrase.json").replaceWithText (synth.call ([&] { return synth.invoke ("snapshot", { uid }); }));
    outDir.getChildFile ("fx-snapshot.json").replaceWithText (fx.call ([&] { return fx.invoke ("snapshot", { "clip-1" }); }));

    // ---- 4. saved state restores with the same link id
    auto saved = synth.call ([&] { return synth.invoke ("getState", { uid }); });
    auto uid2 = synth.call ([&] { return synth.invoke ("initSynth", { saved }); });
    check (uid2 == uid, "reloaded synth keeps its link id");
    synthHub.stop(); fxHub.stop();
    synth.call ([&] { synth.links = nullptr; return juce::String(); }); fx.call ([&] { fx.links = nullptr; return juce::String(); });
    return failures;
}
