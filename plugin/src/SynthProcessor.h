#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "JsCore.h"
#include "CdpRunner.h"
#include "LinkHub.h"
#include "SynthEngine.h"

namespace spindle
{
class SynthEditor;

/** Spindle Synthside: the instrument (VSTi). Its node graph turns a CDP synth source into a note
    bank you play live, or renders a captured phrase locked to the timeline. It runs the
    prototype's Instrument in its own JS core, and links with Spindle's clips (and other
    Synthsides) through the LinkHub.                                                         */
class SynthProcessor : public juce::AudioProcessor,
                       private JsCore::Host,
                       private juce::Timer,
                       private juce::AsyncUpdater
{
public:
    SynthProcessor();
    ~SynthProcessor() override;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout&) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using juce::AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "Spindle Synthside"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return engine.tailSeconds(); }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return "Default"; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock&) override;
    void setStateInformation (const void*, int) override;
    void updateTrackProperties (const TrackProperties&) override;

    // ---- for the editor / tests ----
    JsCore* core() { return jsCore.get(); }
    CdpRunner& cdp() { return cdpRunner; }
    void setCdpFolder (const juce::File&);
    juce::String synthId() const { const juce::ScopedLock sl (lock); return uid; }
    AudioPtr phraseRender() const { const juce::ScopedLock sl (lock); return lastPhrase; }
    void setEditor (SynthEditor* e) { editor = e; }   // message thread
    /** start the instrument now if nothing (saved state, prepareToPlay) has yet */
    void ensureStarted();
    SynthEngine& getEngine() { return engine; }

private:
    // JsCore::Host
    AudioPtr readAudio (const juce::String&, double, double) override { return nullptr; }
    void published (const Published&) override;
    void publishedBank (const juce::String& id, BankPtr) override;
    void statusChanged (const juce::String& id, const juce::String& text, const juce::String& cls, double progress) override;
    void jsEvent (const juce::String& json) override;
    void stateChanged (const juce::String& id, const juce::String& json) override;
    void log (const juce::String& text) override;

    void timerCallback() override;        // audio-side reports -> JS core, tempo, garbage
    void handleAsyncUpdate() override;    // editor events on the message thread
    void emit (const juce::String& json);
    void start (const juce::String& savedState);

    CdpRunner cdpRunner;
    SynthEngine engine;
    std::unique_ptr<JsCore> jsCore;
    std::unique_ptr<LinkHub> linkHub;

    mutable juce::CriticalSection lock;
    juce::String uid, stateJson;          // the synth's link id, and its latest state (saved with the project)
    AudioPtr lastPhrase;
    bool started = false;

    std::atomic<double> hostBpm { 120.0 };
    std::atomic<int> hostNum { 4 }, hostDen { 4 };
    juce::String sentTempo, trackName;

    juce::CriticalSection eventLock;
    juce::StringArray pendingEvents;
    SynthEditor* editor = nullptr;
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (SynthProcessor)
};
} // namespace spindle
