#include "Document.h"
#include "Settings.h"
#include "PlaybackRenderer.h"
#include "Scripts.h"

namespace spindle
{
juce::PropertiesFile& Document::settings() { return sharedSettings(); }

Document::~Document()
{
    *alive = false;
    cancelPendingUpdate();
    if (linkHub) linkHub->stop();
    jsCore.reset();
    linkHub.reset();
    if (listening && getDocument() != nullptr) getDocument()->removeListener (&docListener);
    std::lock_guard<std::mutex> g (readersLock);
    readers.clear();
}

void Document::sourceRemoved (juce::ARAAudioSource* src)
{
    std::shared_ptr<SourceReader> r;
    {
        std::lock_guard<std::mutex> g (readersLock);
        for (auto it = readers.begin(); it != readers.end(); ++it)
            if (it->second->source == src) { r = it->second; readers.erase (it); break; }
    }
    if (r) { std::lock_guard<std::mutex> busy (r->inUse); r->reader.reset(); }   // waits for a read in progress
}

juce::String Document::idOf (const juce::ARAAudioModification* m)
{
    if (m == nullptr) return {};
    auto& pid = m->getPersistentID();
    return pid.empty() ? "mod-" + juce::String::toHexString ((juce::pointer_sized_int) m) : juce::String (pid.c_str());
}

void Document::ensureCore()
{
    if (jsCore) return;
    if (auto* doc = getDocument(); doc != nullptr && ! doc->getAudioSources().empty())
        sampleRate = doc->getAudioSources().front()->getSampleRate();
    auto saved = settings().getValue ("cdpFolder");
    if (saved.isNotEmpty() && juce::File (saved).isDirectory()) cdpRunner.setCdpFolder (juce::File (saved));
    jsCore.reset (new JsCore (static_cast<JsCore::Host&> (*this), cdpRunner, coreScripts(), sampleRate));
    auto* core = jsCore.get();
    linkHub = std::make_unique<LinkHub> ("fx-" + juce::Uuid().toString(), [core] (const juce::String& list) {
        core->post ([core, list] { core->invoke ("setLinks", { list }); });
    });
    core->links = linkHub.get();
}

void Document::setCdpFolder (const juce::File& f)
{
    cdpRunner.setCdpFolder (f);
    settings().setValue ("cdpFolder", f.getFullPathName());
    settings().saveIfNeeded();
    if (jsCore) jsCore->post ([this] { jsCore->invoke ("command", { "*", "{\"cmd\":\"renderAll\"}" }); });
    emit ("{\"type\":\"doc\"}");
}

// ------------------------------------------------------------------ ARA model -> JS

static juce::String nameOf (const ARA::PlugIn::OptionalProperty<ARA::ARAUtf8String>& p, const juce::String& fallback)
{
    const char* s = p;
    return s != nullptr && *s != 0 ? juce::String::fromUTF8 (s) : fallback;
}

juce::String Document::tempoJson()
{
    auto* doc = getDocument();
    juce::Array<juce::var> map;
    int num = 4, den = 4;
    if (doc != nullptr && ! doc->getMusicalContexts().empty())
    {
        auto* mc = doc->getMusicalContexts().front();
        const ARA::PlugIn::HostContentReader<ARA::kARAContentTypeTempoEntries> tempo (mc);
        if (tempo && tempo.getEventCount() >= 2)
        {
            const auto n = tempo.getEventCount();
            std::vector<ARA::ARAContentTempoEntry> e;
            for (ARA::ARAInt32 i = 0; i < n; ++i) e.push_back (tempo[i]);
            // beats are counted from song time 0, as the JS side expects
            auto bpmAt = [&] (size_t i) { auto j = juce::jmin (i, e.size() - 2); auto dt = e[j + 1].timePosition - e[j].timePosition;
                                          return dt > 1e-9 ? 60.0 * (e[j + 1].quarterPosition - e[j].quarterPosition) / dt : 120.0; };
            const double beatAtZero = e[0].quarterPosition - e[0].timePosition * bpmAt (0) / 60.0;
            for (size_t i = 0; i < e.size(); ++i)
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("beat", juce::jmax (0.0, e[i].quarterPosition - beatAtZero));
                o->setProperty ("bpm", bpmAt (i));
                map.add (juce::var (o));
            }
            if (! map.isEmpty()) map.getReference (0).getDynamicObject()->setProperty ("beat", 0.0);
        }
        const ARA::PlugIn::HostContentReader<ARA::kARAContentTypeBarSignatures> bars (mc);
        if (bars && bars.getEventCount() > 0) { num = bars[0].numerator; den = bars[0].denominator; }
    }
    if (map.isEmpty()) { auto* o = new juce::DynamicObject(); o->setProperty ("beat", 0.0); o->setProperty ("bpm", 120.0); map.add (juce::var (o)); }
    auto* root = new juce::DynamicObject();
    root->setProperty ("map", map); root->setProperty ("num", num); root->setProperty ("den", den);
    return juce::JSON::toString (juce::var (root), true);
}

void Document::syncToCore()
{
    ensureCore();
    auto* doc = getDocument();
    if (doc == nullptr) return;

    if (! listening) { doc->addListener (&docListener); listening = true; }
    {
        // one reader per audio source, created here on the model thread
        std::lock_guard<std::mutex> g (readersLock);
        for (auto* src : doc->getAudioSources())
        {
            juce::String sid (src->getPersistentID().c_str());
            auto& r = readers[sid];
            if (r && r->source == src) continue;
            r = std::make_shared<SourceReader>();
            r->source = src;
            r->reader = std::make_unique<juce::ARAAudioSourceReader> (src);
        }
    }

    juce::Array<juce::var> list;
    std::map<juce::String, juce::String> geometry;
    for (auto* src : doc->getAudioSources())
        for (auto* mod : src->getAudioModifications())
        {
            auto& regions = mod->getPlaybackRegions();
            if (regions.empty()) continue;
            auto* pr = regions.front();
            auto id = idOf (mod);
            juce::DynamicObject::Ptr o (new juce::DynamicObject());
            o->setProperty ("id", id);
            juce::String seqName = pr->getRegionSequence() != nullptr ? nameOf (pr->getRegionSequence()->getName(), "Track") : "Track";
            o->setProperty ("name", nameOf (pr->getName(), nameOf (mod->getName(), nameOf (src->getName(), "Clip"))));
            o->setProperty ("trackName", seqName);
            o->setProperty ("sourceId", juce::String (src->getPersistentID().c_str()));
            o->setProperty ("startSec", pr->getStartInPlaybackTime());
            o->setProperty ("durationSec", pr->getDurationInPlaybackTime());
            o->setProperty ("offsetSec", pr->getStartInAudioModificationTime());
            o->setProperty ("sourceRate", src->getSampleRate());
            o->setProperty ("channels", (int) src->getChannelCount());
            geometry[id] = juce::JSON::toString (juce::var (o.get()), true);
            {
                const juce::ScopedLock sl (stateLock);
                if (auto it = pendingStates.find (id); it != pendingStates.end()) { o->setProperty ("state", it->second); pendingStates.erase (it); }
            }
            list.add (juce::var (o.get()));
        }

    auto tempo = tempoJson();
    const bool tempoChanged = tempo != lastTempo, regionsChanged = geometry != knownGeometry || list.size() != (int) knownGeometry.size();
    lastTempo = tempo; knownGeometry = geometry;
    if (! tempoChanged && ! regionsChanged) return;
    auto json = juce::JSON::toString (juce::var (list), true);
    jsCore->post ([this, tempo, json, tempoChanged] {
        if (tempoChanged) jsCore->invoke ("setTempo", { tempo });
        jsCore->invoke ("setRegions", { json });
    });
    emit ("{\"type\":\"doc\"}");
}

void Document::didEndEditing (juce::ARADocument*)
{
    processLock.exitWrite();
    syncToCore();
}

ClipPlayback Document::getPlayback (const juce::String& id) const
{
    const juce::SpinLock::ScopedLockType sl (playLock);
    auto it = playback.find (id);
    return it == playback.end() ? ClipPlayback() : it->second;
}

juce::ARAAudioModification* Document::doCreateAudioModification (juce::ARAAudioSource* src, ARA::ARAAudioModificationHostRef ref,
                                                                 const juce::ARAAudioModification* toClone) noexcept
{
    auto* m = new juce::ARAAudioModification (src, ref, toClone);
    if (toClone != nullptr)
    {
        // a copied clip starts with the original's Spindle graph
        const juce::ScopedLock sl (stateLock);
        if (auto it = states.find (idOf (toClone)); it != states.end()) pendingStates[idOf (m)] = it->second;
    }
    return m;
}

juce::ARAPlaybackRenderer* Document::doCreatePlaybackRenderer() noexcept
{
    return new PlaybackRenderer (getDocumentController(), *this);
}

void Document::doGetPlaybackRegionHeadAndTailTime (const ARA::PlugIn::PlaybackRegion* region, ARA::ARATimeDuration* head, ARA::ARATimeDuration* tail)
{
    *head = 0; *tail = 0;
    auto* pr = static_cast<const juce::ARAPlaybackRegion*> (region);
    auto p = getPlayback (idOf (pr->getAudioModification()));
    if (p.ringTail && p.render)
        *tail = juce::jmax (0.0, p.render->buffer.getNumSamples() / p.render->sampleRate - pr->getDurationInPlaybackTime());
}

// ------------------------------------------------------------------ persistence (inside the .cwp)

bool Document::doStoreObjectsToStream (juce::ARAOutputStream& out, const juce::ARAStoreObjectsFilter* filter) noexcept
{
    auto mods = filter->getAudioModificationsToStore<juce::ARAAudioModification>();
    if (! out.writeInt (1)) return false;                       // archive version
    if (! out.writeInt64 ((juce::int64) mods.size())) return false;
    for (auto* m : mods)
    {
        auto id = idOf (m);
        juce::String state;
        {
            const juce::ScopedLock sl (stateLock);
            if (auto it = states.find (id); it != states.end()) state = it->second;
            else if (auto p = pendingStates.find (id); p != pendingStates.end()) state = p->second;
        }
        if (! out.writeString (id) || ! out.writeString (state)) return false;
    }
    return true;
}

bool Document::doRestoreObjectsFromStream (juce::ARAInputStream& in, const juce::ARARestoreObjectsFilter* filter) noexcept
{
    const auto version = in.readInt();
    if (version != 1) return ! in.failed();
    const auto n = in.readInt64();
    for (juce::int64 i = 0; i < n && ! in.failed(); ++i)
    {
        auto id = in.readString(), state = in.readString();
        auto* m = filter->getAudioModificationToRestoreStateWithID<juce::ARAAudioModification> (id.toRawUTF8());
        if (m == nullptr || state.isEmpty()) continue;
        const juce::ScopedLock sl (stateLock);
        pendingStates[idOf (m)] = state;
    }
    knownGeometry.clear();      // make the next sync resend everything, states included
    return ! in.failed();
}

// ------------------------------------------------------------------ JsCore::Host

AudioPtr Document::readAudio (const juce::String& sourceId, double offsetSec, double durationSec)
{
    std::shared_ptr<SourceReader> r;
    {
        std::lock_guard<std::mutex> g (readersLock);
        if (auto it = readers.find (sourceId); it != readers.end()) r = it->second;
    }
    if (! r) return {};
    std::lock_guard<std::mutex> busy (r->inUse);
    if (! r->reader || ! r->reader->isValid()) return {};
    auto* rd = r->reader.get();
    auto a = std::make_shared<Audio>();
    a->sampleRate = rd->sampleRate;
    auto start = (juce::int64) std::llround (offsetSec * a->sampleRate);
    auto len = (int) juce::jmin ((juce::int64) std::llround (durationSec * a->sampleRate), rd->lengthInSamples - start);
    if (len <= 0) return {};
    a->buffer.setSize ((int) rd->numChannels, len);
    if (! rd->read (&a->buffer, 0, len, start, true, true)) return {};
    return a;
}

void Document::published (const Published& p)
{
    {
        const juce::SpinLock::ScopedLockType sl (playLock);
        auto& c = playback[p.regionId];
        if (p.render) { if (c.render) retired.push_back (c.render); c.render = p.render; }
        c.ringTail = p.tail == "ring";
        c.sourceMode = p.sourceMode == "dry" ? 1 : p.sourceMode == "silent" ? 2 : 0;
        if (p.hasLive) { c.cutoff = p.cutoff; c.res = p.res; c.drive = p.drive; }
    }
    if (p.render)
    {
        // let the host know the clip's sound changed (Cakewalk re-reads tails, bounces etc.)
        juce::MessageManager::callAsync ([this, alive = alive, id = p.regionId] {
            if (! *alive) return;
            if (auto* doc = getDocument())
                for (auto* src : doc->getAudioSources())
                    for (auto* m : src->getAudioModifications())
                        if (idOf (m) == id)
                            for (auto* pr : m->getPlaybackRegions())
                                pr->notifyContentChanged (juce::ARAContentUpdateScopes::samplesAreAffected(), true);
            const juce::SpinLock::ScopedLockType sl (playLock);
            retired.erase (std::remove_if (retired.begin(), retired.end(), [] (const AudioPtr& a) { return a.use_count() <= 1; }), retired.end());
        });
    }
}

bool Document::tryGetPlayback (const juce::String& id, ClipPlayback& out) const
{
    const juce::SpinLock::ScopedTryLockType sl (playLock);
    if (! sl.isLocked()) return false;
    auto it = playback.find (id);
    if (it == playback.end()) { out = {}; return true; }
    out = it->second;
    return true;
}

void Document::statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double progress)
{
    log ("status " + id + ": " + cls + " " + text);
    auto* o = new juce::DynamicObject();
    o->setProperty ("type", "status"); o->setProperty ("regionId", id); o->setProperty ("text", text); o->setProperty ("cls", cls);
    if (progress >= 0) o->setProperty ("progress", progress);
    emit (juce::JSON::toString (juce::var (o), true));
}

void Document::jsEvent (const juce::String& json) { emit (json); }

void Document::stateChanged (const juce::String& id, const juce::String& json)
{
    const juce::ScopedLock sl (stateLock);
    states[id] = json;
}

void Document::log (const juce::String& text)
{
    DBG ("[spindle] " << text);
    static const bool trace = juce::SystemStats::getEnvironmentVariable ("SPINDLE_TRACE", {}).isNotEmpty();
    if (trace) std::fprintf (stderr, "[spindle] %s\n", text.toRawUTF8());
   #if JUCE_DEBUG
    juce::Logger::writeToLog ("[spindle] " + text);
   #endif
    juce::ignoreUnused (text);
}

void Document::emit (const juce::String& json)
{
    { const juce::ScopedLock sl (eventLock); pendingEvents.add (json); }
    triggerAsyncUpdate();
}

void Document::handleAsyncUpdate()
{
    juce::StringArray evs;
    { const juce::ScopedLock sl (eventLock); evs.swapWith (pendingEvents); }
    for (auto& e : evs) listeners.call ([&] (Listener& l) { l.spindleEvent (e); });
}
} // namespace spindle
