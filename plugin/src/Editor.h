#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "Document.h"
#include "WebPanel.h"

namespace spindle
{
class SpindleProcessor;

/** The Region FX window: the shared web editor, showing the clip this instance is on. */
class SpindleEditor : public juce::AudioProcessorEditor,
                      public juce::AudioProcessorEditorARAExtension,
                      private Document::Listener,
                      private WebBackend
{
public:
    explicit SpindleEditor (SpindleProcessor&);
    ~SpindleEditor() override;
    void resized() override;

private:
    void spindleEvent (const juce::String& json) override { if (panel) panel->emit (json); }
    // WebBackend
    JsCore* core() override { return doc != nullptr ? doc->core() : nullptr; }
    juce::String kind() const override { return "regionfx"; }
    juce::String targetId() const override;
    juce::String noTargetReason() const override { return doc == nullptr ? "This instance isn’t attached to a clip (the host didn’t load it through ARA)." : ""; }
    CdpRunner& cdp() override { return doc != nullptr ? doc->cdp() : fallbackCdp; }
    void setCdpFolder (const juce::File& f) override { if (doc != nullptr) doc->setCdpFolder (f); }
    AudioPtr renderOf (const juce::String& id) override;

    SpindleProcessor& proc;
    Document* doc = nullptr;
    CdpRunner fallbackCdp;
    std::unique_ptr<WebPanel> panel;
};
} // namespace spindle
