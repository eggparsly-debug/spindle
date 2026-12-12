#include "Editor.h"
#include "PluginProcessor.h"
#include "PlaybackRenderer.h"

namespace spindle
{
SpindleEditor::SpindleEditor (SpindleProcessor& p)
    : AudioProcessorEditor (&p), AudioProcessorEditorARAExtension (&p), proc (p)
{
    if (auto* pr = proc.getPlaybackRenderer<PlaybackRenderer>()) doc = Document::of (pr->getDocumentController());
    else if (auto* ev = getARAEditorView()) doc = Document::of (ev->getDocumentController());
    if (doc != nullptr) doc->addListener (this);

    panel = std::make_unique<WebPanel> (static_cast<WebBackend&> (*this));
    addAndMakeVisible (*panel);
    setResizable (true, true);
    setResizeLimits (640, 420, 2400, 1600);
    setSize (1100, 760);
}

SpindleEditor::~SpindleEditor()
{
    if (doc != nullptr) doc->removeListener (this);
    panel.reset();
}

void SpindleEditor::resized() { if (panel) panel->setBounds (getLocalBounds()); }

juce::String SpindleEditor::targetId() const
{
    if (doc == nullptr) return {};
    if (auto* pr = proc.getPlaybackRenderer<PlaybackRenderer>())
        for (auto* region : pr->getPlaybackRegions())
            return Document::idOf (region->getAudioModification());
    return {};
}

AudioPtr SpindleEditor::renderOf (const juce::String& id)
{
    ClipPlayback p;
    return doc != nullptr && doc->tryGetPlayback (id, p) ? p.render : nullptr;
}
} // namespace spindle
