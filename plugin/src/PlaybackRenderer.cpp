#include "PlaybackRenderer.h"
#include "Document.h"

namespace spindle
{
PlaybackRenderer::PlaybackRenderer (ARA::PlugIn::DocumentController* dc, Document& d)
    : juce::ARAPlaybackRenderer (dc), doc (d) {}

void PlaybackRenderer::prepareToPlay (double sr, int block, int chans, juce::AudioProcessor::ProcessingPrecision, AlwaysNonRealtime nonRealtime)
{
    sampleRate = sr; maxBlock = block; numChannels = chans;
    temp.setSize (juce::jmax (2, chans), block);
    dryReaders.clear();
    stages.clear();
    for (auto* pr : getPlaybackRegions())
    {
        stages[pr];   // created here, never on the audio thread
        auto* src = pr->getAudioModification()->getAudioSource();
        if (dryReaders.count (src)) continue;
        DryReader r;
        auto raw = std::make_unique<juce::ARAAudioSourceReader> (src);
        if (nonRealtime == AlwaysNonRealtime::yes) r.reader = std::move (raw);
        else
        {
            auto b = std::make_unique<juce::BufferingAudioReader> (raw.release(), *readThread, juce::jmax (4 * block, juce::roundToInt (2.0 * sr)));
            r.buffered = b.get();
            r.reader = std::move (b);
        }
        dryReaders.emplace (src, std::move (r));
    }
}

void PlaybackRenderer::releaseResources()
{
    dryReaders.clear();
    stages.clear();
}

bool PlaybackRenderer::processBlock (juce::AudioBuffer<float>& out, juce::AudioProcessor::Realtime realtime, const juce::AudioPlayHead::PositionInfo& pos) noexcept
{
    out.clear();
    const juce::ScopedTryReadLock edit (doc.processLock);   // the host is mid-edit: skip this block
    if (! edit.isLocked() || ! pos.getIsPlaying()) return true;

    const int n = out.getNumSamples();
    const auto t0 = pos.getTimeInSamples().orFallback (0);
    const juce::Range<juce::int64> block (t0, t0 + n);
    bool ok = true;

    for (auto* pr : getPlaybackRegions())
    {
        auto* mod = pr->getAudioModification();
        ClipPlayback play;
        if (! doc.tryGetPlayback (Document::idOf (mod), play)) continue;
        if (play.sourceMode == 2) continue;

        const auto regionStart = (juce::int64) std::llround (pr->getStartInPlaybackTime() * sampleRate);
        const auto regionLen = (juce::int64) std::llround (pr->getDurationInPlaybackTime() * sampleRate);
        const bool useRender = play.sourceMode == 0 && play.render != nullptr;

        juce::int64 playLen = regionLen;
        if (useRender && play.ringTail)
            playLen = juce::jmax (regionLen, (juce::int64) std::llround (play.render->buffer.getNumSamples() * sampleRate / play.render->sampleRate));
        auto range = block.getIntersectionWith ({ regionStart, regionStart + playLen });
        if (range.isEmpty()) continue;

        const int at = (int) (range.getStart() - t0), len = (int) range.getLength();
        temp.clear (0, n);

        if (useRender)
        {
            const auto& buf = play.render->buffer;
            const double ratio = play.render->sampleRate / sampleRate;
            const int srcCh = buf.getNumChannels(), frames = buf.getNumSamples();
            for (int c = 0; c < juce::jmin (2, temp.getNumChannels()); ++c)
            {
                auto* dst = temp.getWritePointer (c);
                auto* s = buf.getReadPointer (juce::jmin (c, srcCh - 1));
                for (int i = 0; i < len; ++i)
                {
                    const double x = (double) (range.getStart() + i - regionStart) * ratio;
                    const int k = (int) x;
                    if (k < 0 || k >= frames) continue;
                    const float f = (float) (x - k);
                    dst[at + i] = k + 1 < frames ? s[k] + f * (s[k + 1] - s[k]) : s[k];
                }
            }
        }
        else
        {
            auto* src = mod->getAudioSource();
            auto it = dryReaders.find (src);
            if (it == dryReaders.end() || std::abs (src->getSampleRate() - sampleRate) > 0.5) { ok = false; continue; }
            if (it->second.buffered != nullptr) it->second.buffered->setReadTimeout (realtime == juce::AudioProcessor::Realtime::no ? 100 : 0);
            const auto startInSource = range.getStart() - regionStart + (juce::int64) std::llround (pr->getStartInAudioModificationTime() * sampleRate);
            juce::AudioBuffer<float> view (temp.getArrayOfWritePointers(), juce::jmin ((int) src->getChannelCount(), temp.getNumChannels()), n);
            if (! it->second.reader->read (&view, at, len, startInSource, true, true)) ok = false;
            if (src->getChannelCount() == 1 && temp.getNumChannels() > 1) temp.copyFrom (1, at, temp, 0, at, len);
        }

        // short fade at the end of what plays, so a cut never clicks
        const auto fadeLen = (juce::int64) (0.004 * sampleRate), endAt = regionStart + playLen;
        for (int i = 0; i < len; ++i)
        {
            const auto left = endAt - (range.getStart() + i);
            if (left < fadeLen) for (int c = 0; c < temp.getNumChannels(); ++c) temp.getWritePointer (c)[at + i] *= (float) left / (float) fadeLen;
        }

        if (auto st = stages.find (pr); st != stages.end())
            st->second.process (temp.getArrayOfWritePointers(), temp.getNumChannels(), n, sampleRate, play.cutoff, play.res, play.drive);
        for (int c = 0; c < out.getNumChannels(); ++c) out.addFrom (c, at, temp, juce::jmin (c, temp.getNumChannels() - 1), at, len);
    }
    return ok;
}
} // namespace spindle
