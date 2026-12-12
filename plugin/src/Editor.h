#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>
#include "Document.h"

namespace spindle
{
class SpindleProcessor;

/** The plugin window: the prototype's editor (ui.js) in a WebView (WebView2 on Windows),
    talking to the document's JS core through bridge.js. Shows the clip this instance is on. */
class SpindleEditor : public juce::AudioProcessorEditor,
                      public juce::AudioProcessorEditorARAExtension,
                      private Document::Listener
{
public:
    explicit SpindleEditor (SpindleProcessor&);
    ~SpindleEditor() override;

    void resized() override;
    void paint (juce::Graphics&) override;

private:
    void spindleEvent (const juce::String& json) override;
    juce::String clipId() const;                     // the ARA audio modification this window edits
    juce::String infoJson();
    std::optional<juce::WebBrowserComponent::Resource> resource (const juce::String& path);
    void exportRender (const juce::String& id);
    void exportMidi (const juce::String& id, const juce::String& notesJson);

    SpindleProcessor& proc;
    Document* doc = nullptr;
    std::unique_ptr<juce::WebBrowserComponent> web;
    std::unique_ptr<juce::FileChooser> chooser;
    juce::String noAraMessage;
};
} // namespace spindle
