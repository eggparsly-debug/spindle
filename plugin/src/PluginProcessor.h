#pragma once
#include <juce_audio_processors/juce_audio_processors.h>

namespace spindle
{
/** The VST3 itself. All the work happens in the ARA side (Document, PlaybackRenderer); when a
    host loads Spindle without ARA it just passes audio through. */
class SpindleProcessor : public juce::AudioProcessor,
                         public juce::AudioProcessorARAExtension
{
public:
    SpindleProcessor();

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported (const BusesLayout&) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using juce::AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "Spindle"; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override;

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return "Default"; }
    void changeProgramName (int, const juce::String&) override {}

    // the clip graphs live in the ARA document (saved with the project), not in plugin state
    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}

    juce::AudioProcessorARAExtension* getARAClientExtensions() override { return this; }

private:
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (SpindleProcessor)
};
} // namespace spindle
