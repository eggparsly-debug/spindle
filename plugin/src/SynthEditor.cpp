#include "SynthEditor.h"
#include "SynthProcessor.h"

namespace spindle
{
SynthEditor::SynthEditor (SynthProcessor& p) : AudioProcessorEditor (&p), proc (p)
{
    panel = std::make_unique<WebPanel> (static_cast<WebBackend&> (*this));
    addAndMakeVisible (*panel);
    proc.setEditor (this);
    setResizable (true, true);
    setResizeLimits (640, 420, 2400, 1600);
    setSize (1100, 760);
}

SynthEditor::~SynthEditor()
{
    proc.setEditor (nullptr);
    panel.reset();
}

void SynthEditor::resized() { if (panel) panel->setBounds (getLocalBounds()); }
JsCore* SynthEditor::core() { return proc.core(); }
juce::String SynthEditor::targetId() const { return proc.synthId(); }
CdpRunner& SynthEditor::cdp() { return proc.cdp(); }
void SynthEditor::setCdpFolder (const juce::File& f) { proc.setCdpFolder (f); }
AudioPtr SynthEditor::renderOf (const juce::String&) { return proc.phraseRender(); }
} // namespace spindle
