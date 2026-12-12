#pragma once
#include <juce_gui_extra/juce_gui_extra.h>
#include "JsCore.h"
#include "CdpRunner.h"

namespace spindle
{
/** What a plug-in window needs from its plug-in (Region FX document, or a Synthside instance). */
struct WebBackend
{
    virtual ~WebBackend() = default;
    virtual JsCore* core() = 0;
    virtual juce::String kind() const = 0;               // "regionfx" | "instrument"
    virtual juce::String targetId() const = 0;           // the clip / synth this window edits ("" = none yet)
    virtual juce::String noTargetReason() const = 0;
    virtual CdpRunner& cdp() = 0;
    virtual void setCdpFolder (const juce::File&) = 0;
    virtual AudioPtr renderOf (const juce::String& id) = 0;   // for "Export render"
};

/** The prototype's editor (ui.js) in a WebView (WebView2 on Windows), talking to the plug-in's
    JS core through bridge.js. Shared by both plug-ins.                                         */
class WebPanel : public juce::Component
{
public:
    explicit WebPanel (WebBackend&);
    ~WebPanel() override;
    void resized() override;
    void paint (juce::Graphics&) override;

    /** a JSON event for bridge.js (status, rendered, state, live…) */
    void emit (const juce::String& json);

private:
    std::optional<juce::WebBrowserComponent::Resource> resource (const juce::String& path);
    juce::String infoJson();
    void exportRender (const juce::String& id);
    void exportMidi (const juce::String& notesJson);

    WebBackend& backend;
    std::unique_ptr<juce::WebBrowserComponent> web;
    std::unique_ptr<juce::FileChooser> chooser;
    std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>> (true);
};
} // namespace spindle
