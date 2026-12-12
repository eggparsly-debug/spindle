#include "Editor.h"
#include "PluginProcessor.h"
#include "PlaybackRenderer.h"
#include "SpindleWeb.h"

namespace spindle
{
static const char* mimeFor (const juce::String& path)
{
    if (path.endsWith (".html")) return "text/html";
    if (path.endsWith (".js")) return "text/javascript";
    if (path.endsWith (".css")) return "text/css";
    return "application/octet-stream";
}

std::optional<juce::WebBrowserComponent::Resource> SpindleEditor::resource (const juce::String& path)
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

SpindleEditor::SpindleEditor (SpindleProcessor& p)
    : AudioProcessorEditor (&p), AudioProcessorEditorARAExtension (&p), proc (p)
{
    if (auto* pr = proc.getPlaybackRenderer<PlaybackRenderer>()) doc = Document::of (pr->getDocumentController());
    else if (auto* ev = getARAEditorView()) doc = Document::of (ev->getDocumentController());
    if (doc != nullptr) doc->addListener (this);

    using WBC = juce::WebBrowserComponent;
    auto tmp = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("Spindle-WebView");
    auto opts = WBC::Options()
        .withBackend (WBC::Options::Backend::webview2)
        .withWinWebView2Options (WBC::Options::WinWebView2().withUserDataFolder (tmp).withBackgroundColour (juce::Colour (0xff1a1712)))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const juce::String& path) { return resource (path); })
        .withNativeFunction ("getSnapshot", [this] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) {
            auto id = clipId();
            if (doc == nullptr || id.isEmpty())
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("reason", noAraMessage);
                done (juce::JSON::toString (juce::var (o), true));
                return;
            }
            auto* core = doc->core();
            core->post ([core, id, done] {
                auto snap = core->invoke ("snapshot", { id });
                juce::MessageManager::callAsync ([done, snap] { done (snap.isNotEmpty() ? snap : juce::String ("{\"reason\":\"Spindle is starting…\"}")); });
            });
        })
        .withNativeFunction ("setState", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) {
            if (doc != nullptr && a.size() >= 2) { auto* core = doc->core(); auto id = a[0].toString(), st = a[1].toString(); core->post ([core, id, st] { core->invoke ("setState", { id, st }); }); }
            done (true);
        })
        .withNativeFunction ("command", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) {
            if (doc == nullptr || a.size() < 2) { done (false); return; }
            auto* core = doc->core(); auto id = a[0].toString(), cmd = a[1].toString();
            // commands like extractMelody are async in JS: answer when the core says the state changed
            core->post ([core, id, cmd, done] { core->invoke ("command", { id, cmd }); juce::MessageManager::callAsync ([done] { done (true); }); });
        })
        .withNativeFunction ("getInfo", [this] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) { done (infoJson()); })
        .withNativeFunction ("chooseCdpFolder", [this] (const juce::Array<juce::var>&, WBC::NativeFunctionCompletion done) {
            chooser = std::make_unique<juce::FileChooser> ("Choose the CDP8 programs folder (the one with distort.exe, pvoc.exe…)",
                                                           doc != nullptr ? doc->cdp().getCdpFolder() : juce::File());
            chooser->launchAsync (juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectDirectories, [this, done] (const juce::FileChooser& fc) {
                auto f = fc.getResult();
                if (f.isDirectory() && doc != nullptr) doc->setCdpFolder (f);
                done (infoJson());
            });
        })
        .withNativeFunction ("exportRender", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) { if (a.size() >= 1) exportRender (a[0].toString()); done (true); })
        .withNativeFunction ("exportMidi", [this] (const juce::Array<juce::var>& a, WBC::NativeFunctionCompletion done) { if (a.size() >= 2) exportMidi (a[0].toString(), a[1].toString()); done (true); });

    if (doc == nullptr) noAraMessage = "This instance isn’t attached to a clip (the host didn’t load it through ARA).";

    web = std::make_unique<WBC> (opts);
    addAndMakeVisible (*web);
    web->goToURL (WBC::getResourceProviderRoot());

    setResizable (true, true);
    setResizeLimits (640, 420, 2400, 1600);
    setSize (1100, 760);
}

SpindleEditor::~SpindleEditor()
{
    if (doc != nullptr) doc->removeListener (this);
}

void SpindleEditor::paint (juce::Graphics& g) { g.fillAll (juce::Colour (0xff1a1712)); }
void SpindleEditor::resized() { if (web) web->setBounds (getLocalBounds()); }

juce::String SpindleEditor::clipId() const
{
    if (auto* pr = proc.getPlaybackRenderer<PlaybackRenderer>())
        for (auto* region : pr->getPlaybackRegions())
            return Document::idOf (region->getAudioModification());
    return {};
}

juce::String SpindleEditor::infoJson()
{
    auto* o = new juce::DynamicObject();
    if (doc != nullptr)
    {
        auto folder = doc->cdp().getCdpFolder();
        o->setProperty ("found", ! doc->cdp().availableFamilies().isEmpty());
        o->setProperty ("cdp", doc->cdp().availableFamilies().isEmpty()
                                   ? juce::String ("CDP8 not found. Choose the folder with CDP’s programs (distort.exe, pvoc.exe…)")
                                   : doc->cdp().describe() + " · " + folder.getFullPathName());
    }
    else { o->setProperty ("found", false); o->setProperty ("cdp", "not attached to a clip"); }
    return juce::JSON::toString (juce::var (o), true);
}

void SpindleEditor::spindleEvent (const juce::String& json)
{
    if (web) web->emitEventIfBrowserIsVisible ("spindle", json);
}

// ------------------------------------------------------------------ exports

void SpindleEditor::exportRender (const juce::String& id)
{
    if (doc == nullptr) return;
    ClipPlayback p;
    if (! doc->tryGetPlayback (id, p) || ! p.render) return;
    auto render = p.render;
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

void SpindleEditor::exportMidi (const juce::String& id, const juce::String& notesJson)
{
    juce::ignoreUnused (id);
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
    chooser = std::make_unique<juce::FileChooser> ("Save the melody as MIDI (drag it into Cakewalk)", juce::File::getSpecialLocation (juce::File::userMusicDirectory).getChildFile ("Spindle melody.mid"), "*.mid");
    chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::warnAboutOverwriting, [seq, ppq] (const juce::FileChooser& fc) {
        auto f = fc.getResult(); if (f == juce::File()) return;
        f = f.withFileExtension ("mid");
        juce::MidiFile mf; mf.setTicksPerQuarterNote (ppq); mf.addTrack (seq);
        f.deleteFile();
        if (auto os = f.createOutputStream()) mf.writeTo (*os);
    });
}
} // namespace spindle
