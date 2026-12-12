#include "SynthEngine.h"

namespace spindle
{
SynthSettings SynthSettings::fromJson (const juce::String& json)
{
    SynthSettings s;
    auto v = juce::JSON::parse (json);
    s.phraseMode = v["mode"].toString() == "phrase";
    s.capture = (bool) v["capture"];
    s.release = juce::jlimit (0.005f, 8.0f, v.hasProperty ("release") ? (float) (double) v["release"] : 0.25f);
    s.phraseStartBeat = (double) v["phraseStart"];
    if (auto* m = v["ccMap"].getDynamicObject())
        for (auto& p : m->getProperties())
        {
            const int num = p.name.toString().getIntValue();
            if (num > 0 && num < 128) s.ccTarget[(size_t) num] = (int8_t) targetIndex (p.value.toString());
        }
    auto live = v["live"];
    if (live.isObject())
    {
        s.live[0] = live.hasProperty ("cutoff") ? (float) (double) live["cutoff"] : 1.0f;
        s.live[1] = live.hasProperty ("res") ? (float) (double) live["res"] : 0.1f;
        s.live[2] = live.hasProperty ("drive") ? (float) (double) live["drive"] : 0.0f;
    }
    s.learn = targetIndex (v["learn"].toString());
    return s;
}

SynthEngine::SynthEngine() {}

// ------------------------------------------------------------------ publisher side

void SynthEngine::setBank (BankPtr b)
{
    { const juce::ScopedLock rl (retireLock); if (b) retiredBanks.push_back (b); }
    const juce::SpinLock::ScopedLockType sl (slotLock);
    pendingBank = std::move (b); bankChanged = true;
}

void SynthEngine::setPhrase (AudioPtr a)
{
    { const juce::ScopedLock rl (retireLock); if (a) retiredPhrases.push_back (a); }
    const juce::SpinLock::ScopedLockType sl (slotLock);
    pendingPhrase = std::move (a); phraseChanged = true;
}

void SynthEngine::setSettings (const SynthSettings& s)
{
    tailSec = s.release;
    const juce::SpinLock::ScopedLockType sl (slotLock);
    pendingSettings = s; pendingSettings.version = set.version + 1; settingsChanged = true;
}

void SynthEngine::collectGarbage()
{
    // a bank or phrase is only ever freed here, once nothing but this list still holds it
    const juce::ScopedLock rl (retireLock);
    const juce::SpinLock::ScopedLockType sl (slotLock);
    auto unused = [] (const auto& p) { return p.use_count() <= 1; };
    retiredBanks.erase (std::remove_if (retiredBanks.begin(), retiredBanks.end(), unused), retiredBanks.end());
    retiredPhrases.erase (std::remove_if (retiredPhrases.begin(), retiredPhrases.end(), unused), retiredPhrases.end());
}

bool SynthEngine::takeCapture (Capture& out)
{
    if (captureState.load() != 1) return false;
    out.notes.assign (capNotes.begin(), capNotes.begin() + nNotes);
    out.cc.assign (capCc.begin(), capCc.begin() + nCc);
    out.endBeat = lastBeat;
    nNotes = nCc = 0;
    captureState = 0;
    return true;
}

// ------------------------------------------------------------------ audio thread

void SynthEngine::prepare (double sampleRate, int maxBlock)
{
    sr = sampleRate;
    scratch.setSize (2, juce::jmax (1, maxBlock), false, true, true);
    stage.reset();
}

void SynthEngine::noteOn (int pitch, int vel)
{
    // the prototype keeps at most 24 voices, dropping the oldest
    Voice* v = nullptr;
    int active = 0;
    for (auto& x : voices) if (x.active) ++active;
    if (active >= 24 || std::none_of (voices.begin(), voices.end(), [] (const Voice& x) { return ! x.active; }))
    {
        for (auto& x : voices) if (x.active && (v == nullptr || x.age < v->age)) v = &x;
    }
    else
        for (auto& x : voices) if (! x.active) { v = &x; break; }
    if (v == nullptr) return;

    *v = Voice();
    v->active = true; v->pitch = pitch; v->age = ++ageCounter;
    if (bank && ! bank->pitches.empty())
    {
        int best = 0;
        for (int k = 1; k < (int) bank->pitches.size(); ++k)
            if (std::abs (bank->pitches[(size_t) k] - pitch) < std::abs (bank->pitches[(size_t) best] - pitch)) best = k;
        v->bank = bank; v->key = best;
        v->rate = std::pow (2.0, (pitch - bank->pitches[(size_t) best]) / 12.0) * bank->sampleRate / sr;
        v->gain = (float) vel / 127.0f;
    }
    else   // dry fallback while the bank builds: a plain saw, as in the prototype
    {
        v->inc = 440.0 * std::pow (2.0, (pitch - 69) / 12.0) / sr;
        v->gain = (float) vel / 127.0f * 0.45f;
    }
}

void SynthEngine::noteOff (int pitch)
{
    for (auto& v : voices) if (v.active && v.pitch == pitch && ! v.rel) v.rel = true;
}

void SynthEngine::controller (int num, int val)
{
    if (num == 123) { for (auto& v : voices) if (v.active) v.rel = true; return; }
    if (set.learn != 0)
    {
        set.ccTarget[(size_t) num] = (int8_t) set.learn;
        learnedTarget = set.learn; learnedCc = num;
        set.learn = 0;
        return;
    }
    if (num == 1) { layer = (float) val / 127.0f; layerNow = layer; liveDirty = true; return; }
    if (auto t = set.ccTarget[(size_t) num]; t > 0)
    {
        live[t - 1] = (float) val / 127.0f; liveNow[t - 1] = live[t - 1];
        liveDirty = true;
    }
}

void SynthEngine::renderVoices (float* L, float* R, int n)
{
    const float relStep = 1.0f / (float) juce::jmax (1.0, (double) set.release * sr);
    for (auto& v : voices)
    {
        if (! v.active) continue;
        for (int i = 0; i < n; ++i)
        {
            if (v.rel) { v.env -= relStep; if (v.env <= 0) { v.active = false; break; } }
            float sL, sR;
            if (v.bank)
            {
                const auto& layers = v.bank->layers;
                const int nl = (int) layers.size();
                const float x = layer * (float) (nl - 1);
                const int a = juce::jlimit (0, nl - 1, (int) std::floor (x)), b = juce::jmin (nl - 1, a + 1);
                const float f = x - (float) a;
                const auto& A = layers[(size_t) a][(size_t) v.key];
                const auto& B = layers[(size_t) b][(size_t) v.key];
                const int k = (int) v.pos; const float fr = (float) (v.pos - k);
                if (! A || ! B || k + 1 >= A->buffer.getNumSamples() || k + 1 >= B->buffer.getNumSamples()) { v.active = false; break; }
                auto rd = [k, fr] (const Audio& au, int c) {
                    const auto* p = au.buffer.getReadPointer (juce::jmin (c, au.buffer.getNumChannels() - 1));
                    return p[k] + (p[k + 1] - p[k]) * fr;
                };
                sL = rd (*A, 0) * (1 - f) + rd (*B, 0) * f;
                sR = rd (*A, 1) * (1 - f) + rd (*B, 1) * f;
                v.pos += v.rate;
            }
            else
            {
                sL = sR = (float) (1.0 - 2.0 * v.osc) * 0.6f;
                v.osc += v.inc; v.osc -= std::floor (v.osc);
            }
            const float g = v.gain * v.env;
            L[i] += sL * g; R[i] += sR * g;
        }
        if (! v.active) v.bank = nullptr;   // never the last reference (the publisher keeps one)
    }
}

void SynthEngine::process (juce::AudioBuffer<float>& out, const juce::MidiBuffer& midi, const Position& pos)
{
    // pick up anything new (never waits: if the publisher holds the lock, next block)
    {
        const juce::SpinLock::ScopedTryLockType sl (slotLock);
        if (sl.isLocked())
        {
            if (bankChanged) { bank = pendingBank; bankChanged = false; }
            if (phraseChanged) { phrase = pendingPhrase; phraseChanged = false; }
            if (settingsChanged)
            {
                set = pendingSettings; settingsChanged = false;
                for (int k = 0; k < 3; ++k) { live[k] = set.live[k]; liveNow[k] = live[k]; }
            }
        }
    }

    const int n = out.getNumSamples();
    if (scratch.getNumSamples() < n) return;   // host broke its promise: stay silent rather than allocate
    auto* L = scratch.getWritePointer (0); auto* R = scratch.getWritePointer (1);
    juce::FloatVectorOperations::clear (L, n); juce::FloatVectorOperations::clear (R, n);

    // transport edges: a capture pass runs from Play to Stop
    if (wasPlaying && ! pos.playing && capturing)
    {
        capturing = false;
        for (int p = 0; p < 128; ++p)   // notes still held at Stop end there
            if (openVel[(size_t) p] > 0 && nNotes < (int) capNotes.size())
            { capNotes[(size_t) nNotes++] = { openBeat[(size_t) p], lastBeat - openBeat[(size_t) p], p, openVel[(size_t) p] }; openVel[(size_t) p] = 0; }
        set.capture = false;
        captureState = 1;
    }
    if (! wasPlaying && pos.playing && set.capture && captureState.load() == 0)
    {
        capturing = true; nNotes = nCc = 0; openVel.fill (0);
    }
    wasPlaying = pos.playing;
    if (pos.playing) lastBeat = beatAt (pos, n);

    const bool phraseLocked = set.phraseMode && pos.playing && phrase != nullptr && ! capturing;
    int done = 0;
    auto renderTo = [&] (int upTo) { if (upTo > done) { renderVoices (L + done, R + done, upTo - done); done = upTo; } };
    for (const auto meta : midi)
    {
        const auto m = meta.getMessage();
        const int at = juce::jlimit (0, n, meta.samplePosition);
        renderTo (at);
        const double beat = beatAt (pos, at);
        if (m.isNoteOn())
        {
            if (! phraseLocked) noteOn (m.getNoteNumber(), m.getVelocity());
            if (capturing) { openBeat[(size_t) m.getNoteNumber()] = beat; openVel[(size_t) m.getNoteNumber()] = m.getVelocity(); }
        }
        else if (m.isNoteOff())
        {
            noteOff (m.getNoteNumber());
            if (capturing && openVel[(size_t) m.getNoteNumber()] > 0 && nNotes < (int) capNotes.size())
            {
                const auto p = (size_t) m.getNoteNumber();
                capNotes[(size_t) nNotes++] = { openBeat[p], beat - openBeat[p], (int) p, openVel[p] };
                openVel[p] = 0;
            }
        }
        else if (m.isAllNotesOff() || m.isAllSoundOff()) controller (123, 0);
        else if (m.isController())
        {
            controller (m.getControllerNumber(), m.getControllerValue());
            if (capturing && nCc < (int) capCc.size()) capCc[(size_t) nCc++] = { beat, m.getControllerNumber(), m.getControllerValue() };
        }
    }
    renderTo (n);

    // the rendered phrase, locked to the timeline
    if (phraseLocked)
    {
        const auto& a = *phrase;
        const double startSec = (pos.ppq - set.phraseStartBeat) * 60.0 / pos.bpm, step = a.sampleRate / sr;
        const int len = a.buffer.getNumSamples();
        const auto* cl = a.buffer.getReadPointer (0);
        const auto* cr = a.buffer.getReadPointer (juce::jmin (1, a.buffer.getNumChannels() - 1));
        double x = startSec * a.sampleRate;
        for (int i = 0; i < n; ++i, x += step)
        {
            const int k = (int) std::floor (x);
            if (k < 0 || k + 1 >= len) continue;
            const float f = (float) (x - k);
            L[i] += cl[k] + (cl[k + 1] - cl[k]) * f;
            R[i] += cr[k] + (cr[k + 1] - cr[k]) * f;
        }
    }

    float* chans[2] { L, R };
    stage.process (chans, 2, n, sr, live[0], live[1], live[2]);

    if (out.getNumChannels() == 1) { out.copyFrom (0, 0, L, n); out.addFrom (0, 0, R, n); out.applyGain (0.5f); }
    else { out.copyFrom (0, 0, L, n); out.copyFrom (1, 0, R, n); for (int c = 2; c < out.getNumChannels(); ++c) out.clear (c, 0, n); }
}
} // namespace spindle
