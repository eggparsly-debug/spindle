#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "WebPanel.h"

namespace spindle
{
class SynthProcessor;

/** The Synthside window: the same web editor as the Region FX, showing the instrument. */
class SynthEditor : public juce::AudioProcessorEditor, private WebBackend
{
public:
    explicit SynthEditor (SynthProcessor&);
    ~SynthEditor() override;
    void resized() override;
    void spindleEvent (const juce::String& json) { if (panel) panel->emit (json); }

private:
    JsCore* core() override;
    juce::String kind() const override { return "instrument"; }
    juce::String targetId() const override;
    juce::String noTargetReason() const override { return "Spindle Synthside is starting…"; }
    CdpRunner& cdp() override;
    void setCdpFolder (const juce::File&) override;
    AudioPtr renderOf (const juce::String&) override;

    SynthProcessor& proc;
    std::unique_ptr<WebPanel> panel;
};
} // namespace spindle
