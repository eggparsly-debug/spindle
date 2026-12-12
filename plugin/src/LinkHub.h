#pragma once
#include <juce_core/juce_core.h>
#include "JsCore.h"
#include <functional>
#include <map>

namespace spindle
{
/** Links between Spindle plug-ins that live in different binaries (Spindle's Region FX clips and
    any number of Spindle Synthside instances) in the same host.

    They meet in a folder: <temp>/spindle-link/<host process id>/. Each item one of them owns
    (a clip, a synth) is a small JSON file (name, notes, a version) plus WAVs of its dry and
    processed audio. Files are written whole and then renamed into place, so readers never see
    half a file. Each hub watches the folder from its own thread and hands the full list of
    other people's items to `onChange` whenever it differs from last time.                     */
class LinkHub : private juce::Thread
{
public:
    /** `owner` names this plug-in instance (its items are skipped when listing). */
    LinkHub (juce::String owner, std::function<void (const juce::String& json)> onChange);
    ~LinkHub() override;

    /** publish or update one of our items; audio is fetched (and written) only when its key changed */
    void publish (const juce::String& id, const juce::String& metaJson,
                  const std::function<AudioPtr()>& dry, const juce::String& dryKey,
                  const std::function<AudioPtr()>& processed, const juce::String& processedKey);
    void remove (const juce::String& id);
    /** stop watching (no more onChange calls); the items stay until the hub is destroyed */
    void stop() { stopThread (2000); }

    /** the folder this host's plug-ins share */
    static juce::File folder();
    /** write audio as a 32-bit float WAV (also used by tests) */
    static bool writeWav (const juce::File&, const Audio&);
    /** for tests: list the other plug-ins' items now */
    juce::String scanNow();

private:
    void run() override;
    static juce::String safeName (const juce::String& id);

    struct Mine { juce::String dryKey, procKey; juce::File dryFile, procFile; int seq = 0; };
    const juce::String owner;
    std::function<void (const juce::String&)> onChange;
    juce::CriticalSection lock;
    std::map<juce::String, Mine> mine;
    juce::String lastList;
};
} // namespace spindle
