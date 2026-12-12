#pragma once
#include <juce_core/juce_core.h>
#include <map>
#include <vector>

namespace spindle
{
/** Runs CDP8 programs as native processes, exactly as the prototype's command lines say.

    Every job gets a fresh scratch folder: its input files are written there, the steps run
    one after another with that folder as the working directory (so "in.wav out.wav" resolve
    there), and every file left in the folder comes back to the caller.

    CDP is looked for, in order: the folder set with setCdpFolder(), the SPINDLE_CDP_DIR
    environment variable, a "cdp" folder next to the plugin binary, and the usual install
    places (C:\CDPR8\_cdp\_cdprogs, ~/cdpr8/_cdp/_cdprogs …).                                  */
class CdpRunner
{
public:
    using Files = std::vector<std::pair<juce::String, juce::MemoryBlock>>;

    struct Result
    {
        bool ok = false;
        juce::String error;      // CDP's own message (last lines), plus the command that failed
        Files files;
    };

    CdpRunner();

    void setCdpFolder (const juce::File& folder);
    juce::File getCdpFolder() const;
    juce::StringArray availableFamilies() const;      // programs found in the CDP folder
    juce::String describe() const;                    // for the UI: where CDP is, how many programs

    /** steps: each is argv (argv[0] = program name, e.g. "distort"). Blocking. */
    Result run (const std::vector<juce::StringArray>& steps, const Files& inputs, int timeoutMs = 600000);

    static juce::File findDefaultFolder();

private:
    juce::File programFile (const juce::String& family) const;
    juce::File folder;
    mutable juce::CriticalSection lock;
    mutable juce::StringArray familiesCache;
    mutable bool familiesValid = false;
};
} // namespace spindle
