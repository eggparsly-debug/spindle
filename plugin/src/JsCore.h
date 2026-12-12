#pragma once
#include <juce_core/juce_core.h>
#include <juce_audio_basics/juce_audio_basics.h>
#include "CdpRunner.h"
#include <deque>
#include <functional>
#include <memory>

struct JSRuntime;
struct JSContext;

namespace spindle
{
/** Audio handed between the JS core and C++ (de-interleaved float). */
struct Audio
{
    double sampleRate = 0;
    juce::AudioBuffer<float> buffer;
};
using AudioPtr = std::shared_ptr<const Audio>;

/** What the JS core tells the audio side about one clip. */
struct Published
{
    juce::String regionId;
    AudioPtr render;                 // null = settings only
    juce::String key;
    juce::String tail = "cut", sourceMode = "process";
    bool hasLive = false;
    float cutoff = 1.0f, res = 0.1f, drive = 0.0f;
    juce::String settings;           // JSON of everything else the audio side uses (Synthside)
    bool clear = false;              // drop the current render
};

/** Spindle Synthside's note bank: every key of the range, rendered once per mod-wheel layer. */
struct Bank
{
    double sampleRate = 48000;
    std::vector<int> pitches;
    std::vector<std::vector<AudioPtr>> layers;   // [layer][pitch index]
};
using BankPtr = std::shared_ptr<const Bank>;

class LinkHub;

/** Runs the prototype's JavaScript (specs, core, engine, plugin) in QuickJS on its own thread.

    Everything that touches the JS context happens on that thread: post() work to it, or
    call() to run something there and wait for the answer. Timers (setTimeout) and promise
    jobs are pumped by the thread's loop, so async renders just work.                       */
class JsCore : private juce::Thread
{
public:
    struct Host
    {
        virtual ~Host() = default;
        /** read clip audio (ARA audio source, by persistent id), any thread-safe way */
        virtual AudioPtr readAudio (const juce::String& sourceId, double offsetSec, double durationSec) = 0;
        virtual void published (const Published&) = 0;
        virtual void publishedBank (const juce::String&, BankPtr) {}
        virtual void statusChanged (const juce::String& regionId, const juce::String& text, const juce::String& cls, double progress) = 0;
        virtual void jsEvent (const juce::String& json) = 0;
        /** the JS side's latest state for a clip (kept in C++ so saving never waits on the JS thread) */
        virtual void stateChanged (const juce::String& regionId, const juce::String& json) = 0;
        virtual void log (const juce::String& text) { DBG (text); juce::ignoreUnused (text); }
    };

    using Script = std::pair<juce::String, juce::String>;   // name, source

    JsCore (Host&, CdpRunner&, std::vector<Script> scripts, double sampleRate);
    ~JsCore() override;

    /** run on the JS thread, later */
    void post (std::function<void()> fn);

    /** run on the JS thread and wait (returns {} on timeout or if called during shutdown) */
    juce::String call (std::function<juce::String()> fn, int timeoutMs = 4000);

    /** call a __spindle.<name>(args...) with string arguments; returns its result as a string.
        Only valid on the JS thread (use inside post / call). */
    juce::String invoke (const char* name, const juce::StringArray& args = {});

    bool isReady() const noexcept { return ready.load(); }
    juce::String getStartupError() const { const juce::ScopedLock sl (lock); return startupError; }
    juce::String getEngineName() const { const juce::ScopedLock sl (lock); return engineName; }

    // ---- for the native functions (JsCore.cpp) ----
    Host& host;
    CdpRunner& cdp;
    std::atomic<LinkHub*> links { nullptr };
    std::atomic<bool> closing { false };   // set by the owner before the core starts (cross-plugin links)
    juce::ThreadPool cdpPool { 2 };     // CDP jobs run here; the JS thread awaits a promise
    JSContext* context() const noexcept { return ctx; }

private:
    void run() override;
    bool boot();
    void pump();
    juce::String takeException();

    std::vector<Script> scripts;
    double sampleRate;
    JSRuntime* rt = nullptr;
    JSContext* ctx = nullptr;

    juce::CriticalSection lock;
    std::deque<std::function<void()>> queue;
    juce::WaitableEvent wake;
    std::atomic<bool> ready { false };
    juce::String startupError, engineName;
    juce::uint32 t0 = 0;
};
} // namespace spindle
