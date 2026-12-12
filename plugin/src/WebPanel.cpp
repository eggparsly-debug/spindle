#include "WebPanel.h"
#include "SpindleWeb.h"
#include <juce_audio_formats/juce_audio_formats.h>

namespace spindle
{
static const char* mimeFor (const juce::String& path)
{
    if (path.endsWith (".html")) return "text/html";
    if (path.endsWith (".js")) return "text/javascript";
    if (path.endsWith (".css")) return "text/css";
    return "application/octet-stream";
}

std::optional<juce::WebBrowserComponent::Resource> WebPanel::resource (const juce::String& path)
{
    auto file = path == "/" || path.isEmpty() ? juce::String ("editor.html") : path.fromLastOccurrenceOf ("/", false, false).upToFirstOccurrenceOf ("?", false, false);
    for (int i = 0; i < SpindleWeb::namedResourceListSize; ++i)
        if (file == SpindleWeb::originalFilenames[i])
        {
            int size = 0;
            auto* data = SpindleWeb::getNamedResource (SpindleWeb::namedResourceList[i], size);
            std::vector<std::byte> bytes ((size_t) size);
            std::memcpy (bytes.data(), data, (size_t) size);
            return juce::WebBrowserComponent::Resource { std::move (bytes), mimeFor (file) };
        }
    return std::nullopt;
}

WebPanel::WebPanel (WebBackend& b) : backend (b)
{
    using WBC = juce::WebBrowserComponent;
    auto tmp = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("Spindle-WebView");
    // answers come back on the message thread; `alive` guards against a window closed meanwhile
    auto later = [alive = alive] (WBC::NativeFunctionCompletion done, juce::var v) {
        juce::MessageManager::callAsync ([alive, done, v] { if (*alive) done (v); });
    };
    auto opts = WBC::Options()
        .withBackend (WBC::Options::Backend::webview2)
        .withWinWebView2Options (WBC::Options::WinWebView2().withUserDataFolder (tmp).withBackgroundColour (juce::Colour (0xff1a1712)))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const juce::String& path) { return resource (path); })
        .withNativeFunction ("getSnapshot", [this, later] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) {
            auto id = backend.targetId(); auto* core = backend.core();
            if (core == nullptr || id.isEmpty())
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("reason", backend.noTargetReason());
                done (juce::JSON::toString (juce::var (o), true));
                return;
            }
            core->post ([core, id, done, later] {
                auto snap = core->invoke ("snapshot", { id });
                later (done, snap.isNotEmpty() ? snap : juce::String ("{\"reason\":\"Spindle is starting…\"}"));
            });
        })
        .withNativeFunction ("setState", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) {
            if (auto* core = backend.core(); core != nullptr && a.size() >= 2) { auto id = a[0].toString(), st = a[1].toString(); core->post ([core, id, st] { core->invoke ("setState", { id, st }); }); }
            done (true);
        })
        .withNativeFunction ("command", [this, later] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) {
            auto* core = backend.core();
            if (core == nullptr || a.size() < 2) { done (false); return; }
            auto id = a[0].toString(), cmd = a[1].toString();
            core->post ([core, id, cmd, done, later] { core->invoke ("command", { id, cmd }); later (done, true); });
        })
        .withNativeFunction ("getInfo", [this] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) { done (infoJson()); })
        .withNativeFunction ("chooseCdpFolder", [this] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) {
            chooser = std::make_unique<juce::FileChooser> ("Choose the CDP8 programs folder (the one with distort.exe, pvoc.exe…)", backend.cdp().getCdpFolder());
            chooser->launchAsync (juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectDirectories, [this, done] (const juce::FileChooser& fc) {
                auto f = fc.getResult();
                if (f.isDirectory()) backend.setCdpFolder (f);
                done (infoJson());
            });
        })
        .withNativeFunction ("exportRender", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) { if (a.size() >= 1) exportRender (a[0].toString()); done (true); })
        .withNativeFunction ("exportMidi", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) { if (a.size() >= 2) exportMidi (a[1].toString()); done (true); });

    web = std::make_unique<WBC> (opts);
    addAndMakeVisible (*web);
    web->goToURL (WBC::getResourceProviderRoot());
}

WebPanel::~WebPanel() { *alive = false; }

void WebPanel::paint (juce::Graphics& g) { g.fillAll (juce::Colour (0xff1a1712)); }
void WebPanel::resized() { if (web) web->setBounds (getLocalBounds()); }
void WebPanel::emit (const juce::String& json) { if (web) web->emitEventIfBrowserIsVisible ("spindle", json); }

juce::String WebPanel::infoJson()
{
    auto* o = new juce::DynamicObject();
    auto& cdp = backend.cdp();
    o->setProperty ("kind", backend.kind());
    o->setProperty ("found", ! cdp.availableFamilies().isEmpty());
    o->setProperty ("cdp", cdp.availableFamilies().isEmpty()
                               ? juce::String ("CDP8 not found. Choose the folder with CDP’s programs (distort.exe, pvoc.exe…)")
                               : cdp.describe() + " · " + cdp.getCdpFolder().getFullPathName());
    return juce::JSON::toString (juce::var (o), true);
}

void WebPanel::exportRender (const juce::String& id)
{
    auto render = backend.renderOf (id);
    if (! render) return;
    chooser = std::make_unique<juce::FileChooser> ("Save the Spindle render", juce::File::getSpecialLocation (juce::File::userMusicDirectory).getChildFile ("Spindle render.wav"), "*.wav");
    chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::warnAboutOverwriting, [render] (const juce::FileChooser& fc) {
        auto f = fc.getResult(); if (f == juce::File()) return;
        f = f.withFileExtension ("wav"); f.deleteFile();
        juce::WavAudioFormat wav;
        if (auto os = f.createOutputStream())
            if (auto w = wav.createWriterFor (os.get(), render->sampleRate, (unsigned) render->buffer.getNumChannels(), 24, {}, 0))
            {
                os.release();
                std::unique_ptr<juce::AudioFormatWriter> writer (w);
                writer->writeFromAudioSampleBuffer (render->buffer, 0, render->buffer.getNumSamples());
            }
    });
}

void WebPanel::exportMidi (const juce::String& notesJson)
{
    auto notes = juce::JSON::parse (notesJson);
    if (! notes.isArray()) return;
    juce::MidiMessageSequence seq;
    const int ppq = 960;
    for (auto& n : *notes.getArray())
    {
        auto beat = (double) n["beat"], len = (double) n["len"];
        auto pitch = (int) n["pitch"], vel = juce::jlimit (1, 127, (int) n["vel"]);
        seq.addEvent (juce::MidiMessage::noteOn (1, pitch, (juce::uint8) vel), beat * ppq);
        seq.addEvent (juce::MidiMessage::noteOff (1, pitch), (beat + len) * ppq);
    }
    seq.updateMatchedPairs();
    chooser = std::make_unique<juce::FileChooser> ("Save the notes as MIDI (drag it into Cakewalk)", juce::File::getSpecialLocation (juce::File::userMusicDirectory).getChildFile ("Spindle notes.mid"), "*.mid");
    chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::warnAboutOverwriting, [seq, ppq] (const juce::FileChooser& fc) {
        auto f = fc.getResult(); if (f == juce::File()) return;
        f = f.withFileExtension ("mid");
        juce::MidiFile mf; mf.setTicksPerQuarterNote (ppq); mf.addTrack (seq);
        f.deleteFile();
        if (auto os = f.createOutputStream()) mf.writeTo (*os);
    });
}
} // namespace spindle
