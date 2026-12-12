// Headless test of the Spindle core: the prototype JS running in QuickJS, rendering through
// native CDP8, exactly as the plugin does — but with a WAV file standing in for the ARA clip.
//
//   spindle-core-test <cdp folder> <input.wav> <output folder>
#include <juce_core/juce_core.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "JsCore.h"
#include "Scripts.h"
#include <iostream>

using namespace spindle;

struct TestHost : JsCore::Host
{
    AudioPtr clip;
    juce::CriticalSection lock;
    std::map<juce::String, AudioPtr> renders;
    std::map<juce::String, juce::String> lastStatus;
    juce::WaitableEvent changed;

    AudioPtr readAudio (const juce::String& id, double off, double dur) override
    {
        if (id != "src1" || ! clip) return {};
        auto a = std::make_shared<Audio>(); a->sampleRate = clip->sampleRate;
        auto s0 = (int) std::round (off * clip->sampleRate), n = juce::jmin (clip->buffer.getNumSamples() - s0, (int) std::round (dur * clip->sampleRate));
        a->buffer.setSize (clip->buffer.getNumChannels(), juce::jmax (0, n));
        for (int c = 0; c < clip->buffer.getNumChannels(); ++c) a->buffer.copyFrom (c, 0, clip->buffer, c, s0, n);
        return a;
    }
    void published (const Published& p) override
    {
        if (p.render) { const juce::ScopedLock sl (lock); renders[p.regionId] = p.render; }
        changed.signal();
    }
    void statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double) override
    {
        { const juce::ScopedLock sl (lock); lastStatus[id] = cls + "|" + text; }
        std::cout << "  " << juce::Time::getMillisecondCounter() % 100000 << " [" << id << "] " << cls << ": " << text << std::endl;
        changed.signal();
    }
    void stateChanged (const juce::String&, const juce::String&) override {}
    void jsEvent (const juce::String& json) override { std::cout << "  event " << json << std::endl; }
    void log (const juce::String& t) override { std::cout << "  " << juce::Time::getMillisecondCounter() % 100000 << " log " << t << std::endl; }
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

static void saveWav (const juce::File& f, const Audio& a)
{
    f.deleteFile();
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> os (f.createOutputStream().release());
    std::unique_ptr<juce::AudioFormatWriter> w (wav.createWriterFor (os.get(), a.sampleRate, (unsigned) a.buffer.getNumChannels(), 24, {}, 0));
    if (w) { os.release(); w->writeFromAudioSampleBuffer (a.buffer, 0, a.buffer.getNumSamples()); }
}

int main (int argc, char** argv)
{
    if (argc < 4) { std::cerr << "usage: spindle-core-test <cdp folder> <input.wav> <output folder>\n"; return 2; }
    CdpRunner cdp; cdp.setCdpFolder (juce::File (argv[1]));
    std::cout << cdp.describe() << std::endl;
    TestHost host; host.clip = loadWav (juce::File (argv[2]));
    if (! host.clip) { std::cerr << "could not read " << argv[2] << "\n"; return 2; }
    juce::File outDir (argv[3]); outDir.createDirectory();
    auto len = host.clip->buffer.getNumSamples() / host.clip->sampleRate;

    JsCore core (host, cdp, coreScripts(), 48000);
    for (int i = 0; i < 200 && ! core.isReady() && core.getStartupError().isEmpty(); ++i) juce::Thread::sleep (20);
    if (! core.isReady()) { std::cerr << "core failed: " << core.getStartupError() << "\n"; return 1; }
    std::cout << "engine: " << core.getEngineName() << std::endl;

    if (argc > 4)   // debugging: evaluate JS, then print globalThis.__r after the job queue settles
    {
        std::cout << core.call ([&] { return core.invoke ("evalJs", { argv[4] }); }).toStdString() << std::endl;
        juce::Thread::sleep (500);
        std::cout << core.call ([&] { return core.invoke ("evalJs", { "globalThis.__r" }); }).toStdString() << std::endl;
        return 0;
    }
    // build test graphs in JS (node defaults come from the specs)
    struct Case { const char* name; const char* js; };
    const Case cases[] = {
        { "waveset",  "(()=>{const C=SpindleCore,g=C.defaultGraph(),n=C.makeNode('distort repeat',200,40);n.params.multiplier.value=3;n.time={mode:'slice',grid:1,quality:'spectral'};"
                      "const i=g.nodes.find(x=>x.type==='input'),o=g.nodes.find(x=>x.type==='output');g.nodes=[i,n,o];g.edges=[{from:i.id,to:n.id,port:0},{from:n.id,to:o.id,port:0}];return {graph:g};})()" },
        { "blur",     "(()=>{const C=SpindleCore,g=C.defaultGraph(),n=C.makeNode('blur blur',200,40);n.params.blurring.value=40;"
                      "const i=g.nodes.find(x=>x.type==='input'),o=g.nodes.find(x=>x.type==='output');g.nodes=[i,n,o];g.edges=[{from:i.id,to:n.id,port:0},{from:n.id,to:o.id,port:0}];return {graph:g};})()" },
        { "chords",   "(()=>{const C=SpindleCore,g=C.defaultGraph(),n=C.makeNode('filter varibank',200,40);"
                      "const i=g.nodes.find(x=>x.type==='input'),o=g.nodes.find(x=>x.type==='output');g.nodes=[i,n,o];g.edges=[{from:i.id,to:n.id,port:0},{from:n.id,to:o.id,port:0}];return {graph:g};})()" },
    };

    int failures = 0;
    for (auto& c : cases)
    {
        std::cout << "== " << c.name << std::endl;
        auto state = core.call ([&] { return core.invoke ("evalJs", { juce::String ("JSON.stringify(") + c.js + ")" }); });
        juce::String id = juce::String ("r-") + c.name;
        auto regions = "[{\"id\":\"" + id + "\",\"name\":\"" + c.name + "\",\"trackName\":\"Test\",\"sourceId\":\"src1\",\"startSec\":0,\"durationSec\":" + juce::String (len)
                     + ",\"offsetSec\":0,\"startBeat\":0,\"state\":" + juce::JSON::toString (juce::var (state)) + "}]";
        { const juce::ScopedLock sl (host.lock); host.renders.erase (id); host.lastStatus.erase (id); }
        auto t0 = juce::Time::getMillisecondCounter();
        core.post ([&core, regions] { core.invoke ("setTempo", { "{\"map\":[{\"beat\":0,\"bpm\":120}],\"num\":4,\"den\":4}" }); core.invoke ("setRegions", { regions }); });
        AudioPtr got; juce::String st;
        while (juce::Time::getMillisecondCounter() - t0 < 120000)
        {
            host.changed.wait (200);
            const juce::ScopedLock sl (host.lock);
            if (host.renders.count (id)) { got = host.renders[id]; break; }
            st = host.lastStatus[id];
            if (st.startsWith ("err|")) break;
        }
        if (got)
        {
            auto f = outDir.getChildFile (juce::String (c.name) + ".wav");
            saveWav (f, *got);
            std::cout << "  OK " << got->buffer.getNumSamples() / got->sampleRate << " s, peak " << got->buffer.getMagnitude (0, got->buffer.getNumSamples())
                      << ", " << (juce::Time::getMillisecondCounter() - t0) << " ms -> " << f.getFullPathName() << std::endl;
        }
        else { std::cout << "  FAILED " << st << std::endl; ++failures; }
    }
    // responsiveness: while a long CDP job runs, the core must still answer the editor quickly
    {
        std::cout << "== responsive during a long render" << std::endl;
        auto state = core.call ([&] { return core.invoke ("evalJs", { "JSON.stringify((()=>{const C=SpindleCore,g=C.defaultGraph(),n=C.makeNode('stretch time',200,40);n.params.timestretch.value=12;"
            "const i=g.nodes.find(x=>x.type==='input'),o=g.nodes.find(x=>x.type==='output');g.nodes=[i,n,o];g.edges=[{from:i.id,to:n.id,port:0},{from:n.id,to:o.id,port:0}];return {graph:g};})())" }); });
        auto regions = "[{\"id\":\"r-long\",\"name\":\"long\",\"trackName\":\"Test\",\"sourceId\":\"src1\",\"startSec\":0,\"durationSec\":" + juce::String (len)
                     + ",\"offsetSec\":0,\"startBeat\":0,\"state\":" + juce::JSON::toString (juce::var (state)) + "}]";
        core.post ([&core, regions] { core.invoke ("setRegions", { regions }); });
        bool sawBusy = false; juce::uint32 worst = 0;
        for (int k = 0; k < 40; ++k)
        {
            juce::Thread::sleep (100);
            auto t = juce::Time::getMillisecondCounter();
            auto snap = core.call ([&] { return core.invoke ("snapshot", { "r-long" }); }, 2000);
            worst = juce::jmax (worst, juce::Time::getMillisecondCounter() - t);
            if (snap.contains ("\"cls\":\"busy\"")) sawBusy = true;
            const juce::ScopedLock sl (host.lock);
            if (host.renders.count ("r-long")) break;
        }
        std::cout << "  slowest snapshot while rendering: " << worst << " ms" << (sawBusy ? "" : " (render finished before it could be measured)") << std::endl;
        if (worst > 500) { std::cout << "  FAILED: core blocked during CDP" << std::endl; ++failures; }
    }
    auto snap = core.call ([&] { return core.invoke ("snapshot", { "r-long" }); });
    std::cout << "snapshot bytes: " << snap.length() << std::endl;
    if (snap.isEmpty()) { std::cout << "  FAILED: empty snapshot" << std::endl; ++failures; }
    outDir.getChildFile ("snapshot.json").replaceWithText (snap);
    return failures;
}
