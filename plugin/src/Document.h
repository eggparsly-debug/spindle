#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "JsCore.h"
#include "CdpRunner.h"
#include "LinkHub.h"
#include <map>
#include <mutex>

namespace spindle
{
/** What the audio thread plays for one clip (one ARA audio modification). */
struct ClipPlayback
{
    AudioPtr render;                     // the Spindle render (null until the first one lands)
    bool ringTail = false;               // "let it ring" vs "cut at clip end"
    int sourceMode = 0;                  // 0 process, 1 dry, 2 silent (a clip used only as a source)
    float cutoff = 1.0f, res = 0.1f, drive = 0.0f;
};

/** One per ARA document (one per Cakewalk project): owns the JS core and the CDP runner, keeps the
    JS side's list of clips in step with the host, persists every clip's Spindle state in the
    project, and holds the renders the playback renderers read.

    Thread notes: ARA calls arrive on the host's message thread; the JS core runs on its own
    thread; the audio thread only reads `playback` under a SpinLock (try-lock, never blocks).  */
class Document : public juce::ARADocumentControllerSpecialisation,
                 private JsCore::Host,
                 private juce::AsyncUpdater
{
public:
    using juce::ARADocumentControllerSpecialisation::ARADocumentControllerSpecialisation;
    ~Document() override;

    static Document* of (ARA::PlugIn::DocumentController* dc)
    {
        return juce::ARADocumentControllerSpecialisation::getSpecialisedDocumentController<Document> (dc);
    }

    /** Stable id used by the JS side for a clip: its audio modification's persistent id. */
    static juce::String idOf (const juce::ARAAudioModification*);

    // ---- audio thread ----
    /** held (read) by the playback renderers while they process; the host's edits take it for writing */
    juce::ReadWriteLock processLock;
    /** blocking version, for the model thread */
    ClipPlayback getPlayback (const juce::String& id) const;
    /** copy the clip's playback settings; false if busy (just skip this block) */
    bool tryGetPlayback (const juce::String& id, ClipPlayback& out) const;

    // ---- editors (message thread) ----
    struct Listener
    {
        virtual ~Listener() = default;
        virtual void spindleEvent (const juce::String& json) = 0;   // status / rendered / doc changes, as JSON
    };
    void addListener (Listener* l) { listeners.add (l); }
    void removeListener (Listener* l) { listeners.remove (l); }

    JsCore* core() { ensureCore(); return jsCore.get(); }
    CdpRunner& cdp() { return cdpRunner; }
    void setCdpFolder (const juce::File&);
    static juce::PropertiesFile& settings();

protected:
    void willBeginEditing (juce::ARADocument*) override { processLock.enterWrite(); }
    void didEndEditing (juce::ARADocument*) override;
    juce::ARAAudioModification* doCreateAudioModification (juce::ARAAudioSource*, ARA::ARAAudioModificationHostRef,
                                                           const juce::ARAAudioModification* toClone) noexcept override;
    juce::ARAPlaybackRenderer* doCreatePlaybackRenderer() noexcept override;
    bool doRestoreObjectsFromStream (juce::ARAInputStream&, const juce::ARARestoreObjectsFilter*) noexcept override;
    bool doStoreObjectsToStream (juce::ARAOutputStream&, const juce::ARAStoreObjectsFilter*) noexcept override;
    void doGetPlaybackRegionHeadAndTailTime (const ARA::PlugIn::PlaybackRegion*, ARA::ARATimeDuration* head, ARA::ARATimeDuration* tail) override;

private:
    // JsCore::Host
    AudioPtr readAudio (const juce::String& sourceId, double offsetSec, double durationSec) override;
    void published (const Published&) override;
    void statusChanged (const juce::String& regionId, const juce::String& text, const juce::String& cls, double progress) override;
    void jsEvent (const juce::String& json) override;
    void stateChanged (const juce::String& regionId, const juce::String& json) override;
    void log (const juce::String& text) override;

    void handleAsyncUpdate() override;   // pushes queued editor events on the message thread
    void sourceRemoved (juce::ARAAudioSource*);
    struct DocListener : juce::ARADocumentListener
    {
        Document& owner; explicit DocListener (Document& o) : owner (o) {}
        void willRemoveAudioSourceFromDocument (juce::ARADocument*, juce::ARAAudioSource* s) override { owner.sourceRemoved (s); }
    } docListener { *this };
    void ensureCore();
    void syncToCore();                   // regions + tempo -> JS
    juce::String tempoJson();
    void emit (const juce::String& json);

    /* ARA audio readers must be created and destroyed on the model (message) thread but may read
       on any non-realtime thread: one per audio source, made here, read by the JS core only. */
    struct SourceReader
    {
        std::mutex inUse;
        std::unique_ptr<juce::ARAAudioSourceReader> reader;
        juce::ARAAudioSource* source = nullptr;
    };
    std::mutex readersLock;
    std::map<juce::String, std::shared_ptr<SourceReader>> readers;   // by audio source persistent id
    bool listening = false;

    CdpRunner cdpRunner;
    std::unique_ptr<JsCore> jsCore;
    std::unique_ptr<LinkHub> linkHub;    // links to Spindle Synthside instances
    std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>> (true);   // for async callbacks
    double sampleRate = 48000;

    mutable juce::SpinLock playLock;
    std::map<juce::String, ClipPlayback> playback;
    std::vector<AudioPtr> retired;       // old renders, freed off the audio thread

    juce::CriticalSection stateLock;
    std::map<juce::String, juce::String> pendingStates;   // restored / cloned states waiting for the JS side
    std::map<juce::String, juce::String> states;          // mirror of every clip's state, for saving and cloning
    std::map<juce::String, juce::String> knownGeometry;   // last region info sent, to skip no-op syncs
    juce::String lastTempo;

    juce::CriticalSection eventLock;
    juce::StringArray pendingEvents;
    juce::ListenerList<Listener> listeners;
};
} // namespace spindle
