#pragma once
#include <juce_audio_basics/juce_audio_basics.h>
#include "JsCore.h"
#include "LiveStage.h"
#include <array>
#include <atomic>

namespace spindle
{
/** What the JS side tells Synthside's audio engine (parsed off the audio thread). */
struct SynthSettings
{
    bool phraseMode = false, capture = false;
    float release = 0.25f;
    double phraseStartBeat = 0;
    std::array<int8_t, 128> ccTarget {};   // 0 none, 1 cutoff, 2 res, 3 drive
    float live[3] { 1.0f, 0.1f, 0.0f };     // cutoff, res, drive
    int learn = 0;                          // target being learned (1..3) or 0
    juce::uint32 version = 0;

    static int targetIndex (const juce::String& s) { return s == "cutoff" ? 1 : s == "res" ? 2 : s == "drive" ? 3 : 0; }
    static const char* targetName (int i) { return i == 1 ? "cutoff" : i == 2 ? "res" : i == 3 ? "drive" : ""; }
    static SynthSettings fromJson (const juce::String& json);
};

/** Spindle Synthside's real-time side: the same instrument as the prototype's Instrument.process()
    (plugin.js), in C++: note-bank voices with a mod-wheel layer crossfade and release, a dry saw
    while the bank builds, phrase capture from the timeline, locked phrase playback, CC learn and
    the live stage.

    The audio thread never blocks and never frees: new banks, phrases and settings are picked up
    with try-locks, and everything it lets go of is still held (and later freed) by the publisher. */
class SynthEngine
{
public:
    SynthEngine();

    // ---- publisher side (JS core thread / message thread) ----
    void setBank (BankPtr);
    void setPhrase (AudioPtr);            // null clears
    void setSettings (const SynthSettings&);
    void collectGarbage();                // free retired banks/phrases nobody uses any more

    // ---- audio thread ----
    void prepare (double sampleRate, int maxBlock);
    struct Position { bool playing = false; double ppq = 0, bpm = 120; };
    void process (juce::AudioBuffer<float>&, const juce::MidiBuffer&, const Position&);
    double tailSeconds() const { return (double) tailSec.load(); }

    // ---- what the audio side reports (polled by the processor's timer) ----
    struct CapNote { double beat, len; int pitch, vel; };
    struct CapCc { double beat; int num, v; };
    struct Capture { std::vector<CapNote> notes; std::vector<CapCc> cc; double endBeat = 0; };
    /** a finished capture pass, if one is waiting (message thread) */
    bool takeCapture (Capture& out);
    std::atomic<int> learnedCc { -1 }, learnedTarget { 0 };
    std::atomic<bool> liveDirty { false };
    std::atomic<float> liveNow[3] { { 1.0f }, { 0.1f }, { 0.0f } }, layerNow { 0.0f };

private:
    struct Voice
    {
        bool active = false, rel = false;
        int pitch = 0, key = -1; juce::uint32 age = 0;
        double pos = 0, rate = 1, osc = 0, inc = 0;
        float gain = 0, env = 1;
        BankPtr bank;
    };
    void noteOn (int pitch, int vel);
    void noteOff (int pitch);
    void controller (int num, int val);
    void renderVoices (float* L, float* R, int n);
    double beatAt (const Position& p, int frame) const { return p.ppq + frame / sr * p.bpm / 60.0; }

    double sr = 48000;
    std::array<Voice, 32> voices;
    juce::uint32 ageCounter = 0;
    BankPtr bank;
    AudioPtr phrase;
    SynthSettings set;
    float live[3] { 1.0f, 0.1f, 0.0f }, layer = 0;
    bool wasPlaying = false;
    LiveStage stage;
    juce::AudioBuffer<float> scratch;
    std::atomic<float> tailSec { 0.25f };

    // capture: fixed-size buffers written by the audio thread, handed over whole
    bool capturing = false;
    std::array<CapNote, 4096> capNotes; int nNotes = 0;
    std::array<CapCc, 8192> capCc; int nCc = 0;
    std::array<double, 128> openBeat {}; std::array<int, 128> openVel {};
    double lastBeat = 0;
    std::atomic<int> captureState { 0 };   // 0 free, 1 ready for the message thread

    // hand-over slots
    juce::SpinLock slotLock;
    BankPtr pendingBank; AudioPtr pendingPhrase; SynthSettings pendingSettings;
    bool bankChanged = false, phraseChanged = false, settingsChanged = false;
    std::vector<BankPtr> retiredBanks; std::vector<AudioPtr> retiredPhrases;
    juce::CriticalSection retireLock;
};
} // namespace spindle
