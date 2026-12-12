#pragma once
#include <juce_core/juce_core.h>

namespace spindle
{
/** Runs a program with a given working directory, captures stdout+stderr, no console window.
    (juce::ChildProcess can't set the working directory, and CDP needs it.)                  */
struct ProcessResult
{
    bool started = false, timedOut = false;
    int exitCode = -1;
    juce::String output;
};

ProcessResult runProcess (const juce::StringArray& args, const juce::File& workingDir, int timeoutMs);
} // namespace spindle
