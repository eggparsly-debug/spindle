#include "PluginProcessor.h"
#include "Editor.h"
#include "Document.h"

namespace spindle
{
SpindleProcessor::SpindleProcessor()
    : AudioProcessor (BusesProperties().withInput ("Input", juce::AudioChannelSet::stereo(), true)
                                       .withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
}

void SpindleProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    prepareToPlayForARA (sampleRate, samplesPerBlock, getMainBusNumOutputChannels(), getProcessingPrecision());
}

void SpindleProcessor::releaseResources() { releaseResourcesForARA(); }

bool SpindleProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    auto out = layouts.getMainOutputChannelSet();
    return out == juce::AudioChannelSet::mono() || out == juce::AudioChannelSet::stereo();
}

void SpindleProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    juce::ScopedNoDenormals noDenormals;
    if (! processBlockForARA (buffer, isRealtime(), getPlayHead()))
        processBlockBypassed (buffer, midi);
}

double SpindleProcessor::getTailLengthSeconds() const
{
    double tail = 0;
    if (getTailLengthSecondsForARA (tail)) return tail;
    return 0;
}

juce::AudioProcessorEditor* SpindleProcessor::createEditor() { return new SpindleEditor (*this); }
} // namespace spindle

// ---- plugin entry points ----
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new spindle::SpindleProcessor(); }

const ARA::ARAFactory* JUCE_CALLTYPE createARAFactory()
{
    return juce::ARADocumentControllerSpecialisation::createARAFactory<spindle::Document>();
}
