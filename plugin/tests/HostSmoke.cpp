// Loads the built VST3s the way a host does (JUCE's VST3 hosting) and checks the instrument for
// real: it makes sound from MIDI, saves and restores its state, and reports its name/category.
//
//   spindle-host-smoke <path to Spindle Synthside.vst3> [<path to Spindle.vst3>]
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_events/juce_events.h>
#include <iostream>

static std::unique_ptr<juce::AudioPluginInstance> load (const juce::String& path, juce::PluginDescription& desc)
{
    juce::VST3PluginFormat fmt;
    juce::OwnedArray<juce::PluginDescription> found;
    fmt.findAllTypesForFile (found, path);
    if (found.isEmpty()) { std::cout << "  no plug-in in " << path << std::endl; return {}; }
    desc = *found[0];
    juce::String err;
    auto inst = fmt.createInstanceFromDescription (desc, 48000, 512, err);
    if (! inst) std::cout << "  load error: " << err << std::endl;
    return inst;
}

struct PlayHead : juce::AudioPlayHead
{
    PositionInfo info;
    juce::Optional<PositionInfo> getPosition() const override { return info; }
};

static float render (juce::AudioPluginInstance& p, double seconds, int note, PlayHead& ph)
{
    juce::AudioBuffer<float> buf (2, 512); double sum = 0; int64_t n = 0;
    for (int done = 0; done < seconds * 48000; done += 512)
    {
        juce::MidiBuffer m;
        if (done == 0 && note > 0) m.addEvent (juce::MidiMessage::noteOn (1, note, (juce::uint8) 100), 10);
        buf.clear(); p.processBlock (buf, m);
        for (int c = 0; c < 2; ++c) for (int i = 0; i < 512; ++i) { auto x = buf.getSample (c, i); sum += x * x; ++n; }
        juce::MessageManager::getInstance()->runDispatchLoopUntil (1);
        juce::ignoreUnused (ph);
    }
    return (float) std::sqrt (sum / juce::jmax ((int64_t) 1, n));
}

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI gui;
    if (argc < 2) { std::cerr << "usage: spindle-host-smoke <Spindle Synthside.vst3> [Spindle.vst3]\n"; return 2; }
    int failures = 0;
    auto check = [&] (bool ok, const juce::String& what) { std::cout << (ok ? "  OK " : "  FAILED ") << what << std::endl; if (! ok) ++failures; };

    juce::PluginDescription d;
    auto synth = load (argv[1], d);
    check (synth != nullptr, "loaded " + d.name + " (" + d.category + ", instrument: " + (d.isInstrument ? "yes" : "no") + ", " + d.manufacturerName + ")");
    if (! synth) return 1;
    check (d.name == "Spindle Synthside" && d.isInstrument, "named Spindle Synthside, listed as an instrument");
    check (synth->acceptsMidi(), "takes MIDI");

    PlayHead ph; ph.info.setBpm (120); ph.info.setIsPlaying (false); ph.info.setPpqPosition (0);
    synth->setPlayHead (&ph);
    synth->setPlayConfigDetails (0, 2, 48000, 512);
    synth->prepareToPlay (48000, 512);
    auto rms = render (*synth, 0.4, 60, ph);
    check (rms > 0.01f, "plays a note right away (dry saw while the bank builds), rms " + juce::String (rms, 3));

    // wait for the bank (CDP renders) and play again
    for (int i = 0; i < 600; ++i) juce::MessageManager::getInstance()->runDispatchLoopUntil (50);
    render (*synth, 0.3, 0, ph);
    auto rms2 = render (*synth, 0.5, 64, ph);
    check (rms2 > 0.005f, "plays from the note bank, rms " + juce::String (rms2, 3));

    juce::MemoryBlock state; synth->getStateInformation (state);
    check (state.getSize() > 200, "state saved (" + juce::String ((int) state.getSize()) + " bytes)");
    // JUCE's VST3 hosting wraps the plug-in's own state as base64 inside XML: unwrap it
    auto asText = [] (const juce::MemoryBlock& m) {
        juce::MemoryBlock raw = m;
        auto* bytes = static_cast<const char*> (m.getData()); size_t at = 0;
        while (at + 5 < m.getSize() && std::memcmp (bytes + at, "<?xml", 5) != 0) ++at;
        if (auto xml = juce::parseXML (juce::String::fromUTF8 (bytes + at, (int) (m.getSize() - at))))
            if (auto* comp = xml->getChildByName ("IComponent")) { raw.reset(); raw.fromBase64Encoding (comp->getAllSubText()); }
        juce::String t; auto* b = static_cast<const char*> (raw.getData());
        for (size_t i = 0; i < raw.getSize(); ++i) t += juce::String::charToString ((juce::juce_wchar) (juce::uint8) (b[i] ? b[i] : ' '));
        return t;
    };
    auto text = asText (state);
    if (juce::SystemStats::getEnvironmentVariable ("SPINDLE_SMOKE_DUMP", {}).isNotEmpty()) std::cout << state.toString().substring (0, 600) << "\n---\n" << text.substring (0, 400) << std::endl;
    auto uidPos = text.indexOf ("syn-");
    auto uid = uidPos >= 0 ? text.substring (uidPos, uidPos + 11) : juce::String();
    check (uid.isNotEmpty(), "state has the synth's link id " + uid);

    juce::PluginDescription d2;
    auto again = load (argv[1], d2);
    again->setPlayHead (&ph);
    again->setStateInformation (state.getData(), (int) state.getSize());
    again->setPlayConfigDetails (0, 2, 48000, 512);
    again->prepareToPlay (48000, 512);
    for (int i = 0; i < 100; ++i) juce::MessageManager::getInstance()->runDispatchLoopUntil (20);
    juce::MemoryBlock state2; again->getStateInformation (state2);
    check (uid.isNotEmpty() && asText (state2).contains (uid), "restored instance keeps the link id");

    // the editor opens (WebView2 on Windows; on Linux JUCE's WebKit view if available)
    if (juce::SystemStats::getEnvironmentVariable ("SPINDLE_SMOKE_EDITOR", {}).isNotEmpty())
    {
        std::unique_ptr<juce::AudioProcessorEditor> ed (synth->createEditorIfNeeded());
        check (ed != nullptr, "editor created");
        for (int i = 0; i < 40; ++i) juce::MessageManager::getInstance()->runDispatchLoopUntil (50);
        ed.reset();
    }

    if (argc > 2)
    {
        juce::PluginDescription d3;
        auto fx = load (argv[2], d3);
        check (fx != nullptr && d3.name == "Spindle" && ! d3.isInstrument, "Spindle (Region FX) still loads alongside: " + d3.name);
    }
    synth->releaseResources(); again->releaseResources();
    synth.reset(); again.reset();
    for (int i = 0; i < 10; ++i) juce::MessageManager::getInstance()->runDispatchLoopUntil (20);
    std::cout << (failures ? "FAILURES: " : "all good ") << failures << std::endl;
    return failures;
}
