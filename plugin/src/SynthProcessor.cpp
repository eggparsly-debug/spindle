#include "SynthProcessor.h"
#include "SynthEditor.h"
#include "Scripts.h"
#include "Settings.h"

namespace spindle
{
SynthProcessor::SynthProcessor()
    : AudioProcessor (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
    auto saved = sharedSettings().getValue ("cdpFolder");
    if (saved.isNotEmpty() && juce::File (saved).isDirectory()) cdpRunner.setCdpFolder (juce::File (saved));
    jsCore.reset (new JsCore (static_cast<JsCore::Host&> (*this), cdpRunner, coreScripts(), 48000.0));
    auto* c = jsCore.get();
    linkHub = std::make_unique<LinkHub> ("synth-" + juce::Uuid().toString(), [c] (const juce::String& list) {
        c->post ([c, list] { c->invoke ("setLinks", { list }); });
    });
    c->links = linkHub.get();
    startTimerHz (30);
}

SynthProcessor::~SynthProcessor()
{
    stopTimer();
    cancelPendingUpdate();
    linkHub->stop();
    jsCore.reset();
    linkHub.reset();
}

void SynthProcessor::start (const juce::String& saved)
{
    { const juce::ScopedLock sl (lock); started = true; if (saved.isNotEmpty()) stateJson = saved; }
    auto* c = jsCore.get();
    c->post ([this, c, saved, tn = trackName] {
        if (tn.isNotEmpty()) c->invoke ("setTrackName", { tn });
        auto id = c->invoke ("initSynth", { saved });
        { const juce::ScopedLock sl (lock); uid = id; }
        emit ("{\"type\":\"state\",\"regionId\":" + juce::JSON::toString (id) + "}");
    });
}

void SynthProcessor::ensureStarted()
{
    bool s; { const juce::ScopedLock sl (lock); s = started; }
    if (! s) start ({});
}

void SynthProcessor::setCdpFolder (const juce::File& f)
{
    cdpRunner.setCdpFolder (f);
    sharedSettings().setValue ("cdpFolder", f.getFullPathName());
    sharedSettings().saveIfNeeded();
    auto* c = jsCore.get();
    c->post ([c] { c->invoke ("command", { "*", "{\"cmd\":\"renderAll\"}" }); });
    emit ("{\"type\":\"doc\"}");
}

// ------------------------------------------------------------------ audio

void SynthProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    engine.prepare (sampleRate, juce::jmax (samplesPerBlock, 8192));
    auto* c = jsCore.get();
    c->post ([c, sampleRate] { c->invoke ("setSampleRate", { juce::String (sampleRate) }); });
    ensureStarted();
}

bool SynthProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    auto out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::mono() || out == juce::AudioChannelSet::stereo();
}

void SynthProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    juce::ScopedNoDenormals noDenormals;
    SynthEngine::Position pos;
    if (auto* ph = getPlayHead())
        if (auto info = ph->getPosition())
        {
            pos.playing = info->getIsPlaying() || info->getIsRecording();
            if (auto bpm = info->getBpm()) pos.bpm = juce::jmax (1.0, *bpm);
            if (auto ppq = info->getPpqPosition()) pos.ppq = *ppq;
            else if (auto t = info->getTimeInSeconds()) pos.ppq = *t * pos.bpm / 60.0;
            if (auto ts = info->getTimeSignature()) { hostNum = ts->numerator; hostDen = ts->denominator; }
            hostBpm = pos.bpm;
        }
    engine.process (buffer, midi, pos);
}

// ------------------------------------------------------------------ state

void SynthProcessor::getStateInformation (juce::MemoryBlock& out)
{
    juce::String s; { const juce::ScopedLock sl (lock); s = stateJson; }
    juce::MemoryOutputStream os (out, false);
    os.writeString ("spindle-synthside 1");
    os.writeString (s);
}

void SynthProcessor::setStateInformation (const void* data, int size)
{
    juce::MemoryInputStream is (data, (size_t) size, false);
    if (is.readString() != "spindle-synthside 1") return;
    auto s = is.readString();
    if (s.isNotEmpty()) start (s);   // (re)creates the instrument with its saved link id
}

void SynthProcessor::updateTrackProperties (const TrackProperties& p)
{
    trackName = p.name.value_or (juce::String());
    auto name = trackName; auto* c = jsCore.get();
    c->post ([c, name] { c->invoke ("setTrackName", { name }); });
}

// ------------------------------------------------------------------ JS core -> here

void SynthProcessor::published (const Published& p)
{
    if (p.settings.isNotEmpty()) engine.setSettings (SynthSettings::fromJson (p.settings));
    if (p.render || p.clear)
    {
        engine.setPhrase (p.render);
        const juce::ScopedLock sl (lock); lastPhrase = p.render;
    }
}

void SynthProcessor::publishedBank (const juce::String&, BankPtr b) { engine.setBank (std::move (b)); }

void SynthProcessor::statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double progress)
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("type", "status"); o->setProperty ("regionId", id); o->setProperty ("text", text); o->setProperty ("cls", cls);
    o->setProperty ("progress", progress < 0 ? juce::var() : juce::var (progress));
    emit (juce::JSON::toString (juce::var (o), true));
}

void SynthProcessor::jsEvent (const juce::String& json) { emit (json); }

void SynthProcessor::stateChanged (const juce::String&, const juce::String& json)
{
    const juce::ScopedLock sl (lock); stateJson = json;
}

void SynthProcessor::log (const juce::String& text)
{
    DBG ("Spindle Synthside: " << text);
    if (juce::SystemStats::getEnvironmentVariable ("SPINDLE_LOG", {}).isNotEmpty()) std::fprintf (stderr, "[synth] %s\n", text.toRawUTF8());
}

void SynthProcessor::emit (const juce::String& json)
{
    { const juce::ScopedLock sl (eventLock); pendingEvents.add (json); }
    triggerAsyncUpdate();
}

void SynthProcessor::handleAsyncUpdate()
{
    juce::StringArray events; { const juce::ScopedLock sl (eventLock); events.swapWith (pendingEvents); }
    if (editor != nullptr) for (auto& e : events) editor->spindleEvent (e);
}

// ------------------------------------------------------------------ audio side -> JS core

void SynthProcessor::timerCallback()
{
    auto* c = jsCore.get();
    auto id = synthId();

    // the host's tempo (one tempo: plug-ins only see the current one)
    auto tempo = "{\"map\":[{\"beat\":0,\"bpm\":" + juce::String (hostBpm.load(), 4) + "}],\"num\":" + juce::String (hostNum.load()) + ",\"den\":" + juce::String (hostDen.load()) + "}";
    if (tempo != sentTempo) { sentTempo = tempo; c->post ([c, tempo] { c->invoke ("setTempo", { tempo }); }); }

    if (id.isEmpty()) return;

    SynthEngine::Capture cap;
    if (engine.takeCapture (cap))
    {
        juce::Array<juce::var> notes; juce::DynamicObject::Ptr cc = new juce::DynamicObject();
        for (auto& n : cap.notes)
        {
            auto* o = new juce::DynamicObject();
            o->setProperty ("beat", n.beat); o->setProperty ("len", n.len); o->setProperty ("pitch", n.pitch); o->setProperty ("vel", n.vel);
            notes.add (juce::var (o));
        }
        for (auto& e : cap.cc)
        {
            juce::Identifier k (juce::String (e.num));
            if (! cc->hasProperty (k)) cc->setProperty (k, juce::Array<juce::var>());
            auto* o = new juce::DynamicObject(); o->setProperty ("beat", e.beat); o->setProperty ("v", e.v);
            cc->getProperty (k).getArray()->add (juce::var (o));
        }
        auto* o = new juce::DynamicObject();
        o->setProperty ("notes", notes); o->setProperty ("cc", juce::var (cc.get()));
        o->setProperty ("endSec", cap.endBeat * 60.0 / hostBpm.load());
        auto json = juce::JSON::toString (juce::var (o), true);
        c->post ([c, id, json] { c->invoke ("captured", { id, json }); });
    }

    if (int num = engine.learnedCc.exchange (-1); num >= 0)
    {
        juce::String target = SynthSettings::targetName (engine.learnedTarget.load());
        c->post ([c, id, num, target] { c->invoke ("learned", { id, juce::String (num), target }); });
    }

    if (engine.liveDirty.exchange (false))
    {
        auto* lv = new juce::DynamicObject();
        lv->setProperty ("cutoff", engine.liveNow[0].load()); lv->setProperty ("res", engine.liveNow[1].load()); lv->setProperty ("drive", engine.liveNow[2].load());
        auto* o = new juce::DynamicObject();
        o->setProperty ("live", juce::var (lv)); o->setProperty ("layer", engine.layerNow.load());
        auto json = juce::JSON::toString (juce::var (o), true);
        c->post ([c, id, json] { c->invoke ("liveMoved", { id, json }); });
        o->setProperty ("type", "live"); o->setProperty ("regionId", id);
        if (editor != nullptr) editor->spindleEvent (juce::JSON::toString (juce::var (o), true));
    }

    engine.collectGarbage();
}

juce::AudioProcessorEditor* SynthProcessor::createEditor() { ensureStarted(); return new SynthEditor (*this); }
} // namespace spindle

// ---- plugin entry point ----
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new spindle::SynthProcessor(); }
