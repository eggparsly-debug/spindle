#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "LiveStage.h"
#include <map>

namespace spindle
{
class Document;

/** one shared read-ahead thread for every instance's dry-clip readers */
struct ReadThread : juce::TimeSliceThread { ReadThread() : juce::TimeSliceThread ("Spindle clip reader") { startThread (juce::Thread::Priority::high); } };

/** Plays this plugin instance's clips: the Spindle render once it exists, the dry clip until
    then (or when set to "dry"), nothing for clips used only as a source. Then the live stage. */
class PlaybackRenderer : public juce::ARAPlaybackRenderer
{
public:
    PlaybackRenderer (ARA::PlugIn::DocumentController*, Document&);

    void prepareToPlay (double sampleRate, int maxBlock, int numChannels, juce::AudioProcessor::ProcessingPrecision, AlwaysNonRealtime) override;
    void releaseResources() override;
    bool processBlock (juce::AudioBuffer<float>&, juce::AudioProcessor::Realtime, const juce::AudioPlayHead::PositionInfo&) noexcept override;
    using juce::ARAPlaybackRenderer::processBlock;

private:
    struct DryReader
    {
        std::unique_ptr<juce::AudioFormatReader> reader;
        juce::BufferingAudioReader* buffered = nullptr;
    };

    Document& doc;
    double sampleRate = 48000;
    int maxBlock = 512, numChannels = 2;
    juce::AudioBuffer<float> temp;
    std::map<juce::ARAAudioSource*, DryReader> dryReaders;
    std::map<const void*, LiveStage> stages;
    juce::SharedResourcePointer<ReadThread> readThread;
};
} // namespace spindle
