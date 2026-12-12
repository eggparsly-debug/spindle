#include "JsCore.h"
#include "LinkHub.h"

extern "C" {
#include "quickjs.h"
}

namespace spindle
{
namespace
{
    JsCore& self (JSContext* c) { return *static_cast<JsCore*> (JS_GetContextOpaque (c)); }

    juce::String str (JSContext* c, JSValueConst v)
    {
        size_t len = 0;
        auto* s = JS_ToCStringLen (c, &len, v);
        if (! s) return {};
        juce::String r = juce::String::fromUTF8 (s, (int) len);
        JS_FreeCString (c, s);
        return r;
    }

    double num (JSContext* c, JSValueConst v, double def = 0)
    {
        if (JS_IsUndefined (v) || JS_IsNull (v)) return def;
        double d = def;
        if (JS_ToFloat64 (c, &d, v) < 0) return def;
        return d;
    }

    juce::String propStr (JSContext* c, JSValueConst o, const char* k)
    {
        auto v = JS_GetPropertyStr (c, o, k);
        juce::String r = (JS_IsUndefined (v) || JS_IsNull (v)) ? juce::String() : str (c, v);
        JS_FreeValue (c, v);
        return r;
    }

    double propNum (JSContext* c, JSValueConst o, const char* k, double def)
    {
        auto v = JS_GetPropertyStr (c, o, k);
        auto r = num (c, v, def);
        JS_FreeValue (c, v);
        return r;
    }

    int64_t length (JSContext* c, JSValueConst arr)
    {
        int64_t n = 0;
        if (JS_GetLength (c, arr, &n) < 0) return 0;
        return n;
    }

    /** bytes of a Uint8Array / any typed array / ArrayBuffer */
    const uint8_t* bytes (JSContext* c, JSValueConst v, size_t& size, JSValue& holder)
    {
        holder = JS_UNDEFINED;
        if (JS_IsArrayBuffer (v)) return JS_GetArrayBuffer (c, &size, v);
        size_t off = 0, len = 0, per = 0;
        holder = JS_GetTypedArrayBuffer (c, v, &off, &len, &per);
        if (JS_IsException (holder)) { JS_FreeValue (c, JS_GetException (c)); holder = JS_UNDEFINED; size = 0; return nullptr; }
        size_t total = 0;
        auto* p = JS_GetArrayBuffer (c, &total, holder);
        size = len;
        return p ? p + off : nullptr;
    }


    // ---------------- fast audio helpers (QuickJS is an interpreter: per-sample loops live here) ----------------

    /** Float32Array[] from a JS array of typed arrays; pointers valid while `holders` are alive */
    struct Channels
    {
        std::vector<const float*> ptr; std::vector<size_t> len; std::vector<JSValue> holders, vals;
        JSContext* c = nullptr;
        ~Channels() { for (auto& h : holders) JS_FreeValue (c, h); for (auto& v : vals) JS_FreeValue (c, v); }
        size_t frames() const { size_t n = 0; for (auto l : len) n = juce::jmax (n, l); return n; }
    };
    void readChannels (JSContext* c, JSValueConst arr, Channels& out)
    {
        out.c = c;
        for (int64_t i = 0, n = length (c, arr); i < n; ++i)
        {
            auto v = JS_GetPropertyUint32 (c, arr, (uint32_t) i); size_t size = 0; JSValue h;
            auto* b = bytes (c, v, size, h);
            out.ptr.push_back (reinterpret_cast<const float*> (b)); out.len.push_back (b ? size / sizeof (float) : 0);
            out.holders.push_back (h); out.vals.push_back (v);
        }
    }
    JSValue newFloat32Array (JSContext* c, const float* data, size_t n)
    {
        auto buf = JS_NewArrayBufferCopy (c, reinterpret_cast<const uint8_t*> (data), n * sizeof (float));
        auto r = JS_NewTypedArray (c, 1, &buf, JS_TYPED_ARRAY_FLOAT32);
        JS_FreeValue (c, buf);
        return r;
    }

    // wavEncode({channels, sr}) -> Uint8Array (32-bit float WAV, same layout as engine.js)
    JSValue nWavEncode (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 1) return JS_ThrowTypeError (c, "wavEncode(audio)");
        auto chs = JS_GetPropertyStr (c, argv[0], "channels");
        Channels ch; readChannels (c, chs, ch); JS_FreeValue (c, chs);
        const auto sr = (uint32_t) propNum (c, argv[0], "sr", 48000);
        const size_t n = ch.frames(), k = juce::jmax ((size_t) 1, ch.ptr.size()), bytesData = n * k * 4;
        std::vector<uint8_t> out (44 + bytesData);
        auto put32 = [&] (size_t o, uint32_t v) { for (int i = 0; i < 4; ++i) out[o + (size_t) i] = (uint8_t) (v >> (8 * i)); };
        auto put16 = [&] (size_t o, uint16_t v) { out[o] = (uint8_t) v; out[o + 1] = (uint8_t) (v >> 8); };
        std::memcpy (out.data(), "RIFF", 4); put32 (4, (uint32_t) (36 + bytesData)); std::memcpy (out.data() + 8, "WAVEfmt ", 8);
        put32 (16, 16); put16 (20, 3); put16 (22, (uint16_t) k); put32 (24, sr); put32 (28, sr * (uint32_t) k * 4); put16 (32, (uint16_t) (k * 4)); put16 (34, 32);
        std::memcpy (out.data() + 36, "data", 4); put32 (40, (uint32_t) bytesData);
        auto* f = reinterpret_cast<float*> (out.data() + 44);   // little-endian hosts only (x86/ARM)
        for (size_t i = 0; i < n; ++i)
            for (size_t j = 0; j < k; ++j)
                *f++ = (j < ch.ptr.size() && ch.ptr[j] && i < ch.len[j]) ? ch.ptr[j][i] : 0.0f;
        return JS_NewUint8ArrayCopy (c, out.data(), out.size());
    }

    // wavDecode(Uint8Array) -> {sr, channels:[Float32Array]}; PCM 8/16/24/32, float 32/64, extensible.
    // Garbage samples (NaN, inf, |x| >= 64: some CDP modes emit them) become 0, as engine.js does.
    JSValue nWavDecode (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 1) return JS_ThrowTypeError (c, "wavDecode(bytes)");
        size_t size = 0; JSValue h;
        auto* b = bytes (c, argv[0], size, h);
        auto fail = [&] (const char* m) { JS_FreeValue (c, h); return JS_ThrowPlainError (c, "%s", m); };
        if (! b || size < 12 || std::memcmp (b, "RIFF", 4) != 0) return fail ("not a WAV file");
        auto u16 = [&] (size_t o) { return (uint32_t) b[o] | ((uint32_t) b[o + 1] << 8); };
        auto u32 = [&] (size_t o) { return u16 (o) | (u16 (o + 2) << 16); };
        uint32_t tag = 0, nch = 0, sr = 0, bits = 0;
        size_t o = 12;
        while (o + 8 <= size)
        {
            const bool isFmt = std::memcmp (b + o, "fmt ", 4) == 0, isData = std::memcmp (b + o, "data", 4) == 0;
            size_t sz = u32 (o + 4);
            if (isFmt)
            {
                tag = u16 (o + 8); nch = u16 (o + 10); sr = u32 (o + 12); bits = u16 (o + 22);
                if (tag == 0xFFFE && sz >= 40) tag = u16 (o + 8 + 24);
            }
            if (isData)
            {
                if (nch == 0 || bits == 0) return fail ("WAV has no fmt chunk");
                if (sz > size - o - 8 || sz == 0xFFFFFFFFu) sz = size - o - 8;
                const size_t bps = bits / 8, frames = sz / (bps * nch);
                const uint8_t* p = b + o + 8;
                std::vector<std::vector<float>> chs (nch, std::vector<float> (frames));
                for (size_t i = 0; i < frames; ++i)
                    for (size_t k = 0; k < nch; ++k, p += bps)
                    {
                        double v;
                        if (tag == 3) { if (bps == 8) { double d; std::memcpy (&d, p, 8); v = d; } else { float f; std::memcpy (&f, p, 4); v = f; } }
                        else if (bps == 2) v = (int16_t) (p[0] | (p[1] << 8)) / 32768.0;
                        else if (bps == 3) v = (int32_t) ((uint32_t) p[0] << 8 | (uint32_t) p[1] << 16 | (uint32_t) p[2] << 24) / 2147483648.0;
                        else if (bps == 1) v = (p[0] - 128) / 128.0;
                        else { int32_t x; std::memcpy (&x, p, 4); v = x / 2147483648.0; }
                        chs[k][i] = std::abs (v) < 64.0 ? (float) v : 0.0f;
                    }
                JS_FreeValue (c, h);
                auto obj = JS_NewObject (c);
                JS_SetPropertyStr (c, obj, "sr", JS_NewFloat64 (c, sr));
                auto arr = JS_NewArray (c);
                for (uint32_t k = 0; k < nch; ++k) JS_SetPropertyUint32 (c, arr, k, newFloat32Array (c, chs[k].data(), frames));
                JS_SetPropertyStr (c, obj, "channels", arr);
                return obj;
            }
            o += 8 + sz + (sz & 1);
        }
        return fail ("no data chunk in WAV");
    }

    // finalise(channels, nch) -> {channels, peak}: copies to nch channels, scales down if peak > 0.99 (core.js finalise)
    JSValue nFinalise (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_ThrowTypeError (c, "finalise(channels, nch)");
        Channels ch; readChannels (c, argv[0], ch);
        const int nch = (int) num (c, argv[1], 2);
        const size_t n = ch.frames();
        std::vector<std::vector<float>> out ((size_t) nch);
        float pk = 0;
        for (int k = 0; k < nch; ++k)
        {
            const size_t src = (size_t) juce::jmin (k, (int) ch.ptr.size() - 1);
            out[(size_t) k].assign (n, 0.0f);
            if (ch.ptr.empty() || ! ch.ptr[src]) continue;
            std::copy (ch.ptr[src], ch.ptr[src] + ch.len[src], out[(size_t) k].begin());
            for (auto v : out[(size_t) k]) pk = juce::jmax (pk, std::abs (v));
        }
        if (pk > 0.99f) for (auto& v : out) for (auto& x : v) x *= 0.99f / pk;
        auto obj = JS_NewObject (c), arr = JS_NewArray (c);
        for (int k = 0; k < nch; ++k) JS_SetPropertyUint32 (c, arr, (uint32_t) k, newFloat32Array (c, out[(size_t) k].data(), n));
        JS_SetPropertyStr (c, obj, "channels", arr);
        JS_SetPropertyStr (c, obj, "peak", JS_NewFloat64 (c, pk));
        return obj;
    }

    // peaks(Float32Array, n) -> [max |x| per bin] (the editor's waveform)
    JSValue nPeaks (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_ThrowTypeError (c, "peaks(samples, n)");
        size_t size = 0; JSValue h; auto* b = bytes (c, argv[0], size, h);
        const auto* x = reinterpret_cast<const float*> (b); const size_t len = b ? size / sizeof (float) : 0;
        const size_t bins = (size_t) juce::jmax (1.0, num (c, argv[1], 1200)), step = juce::jmax ((size_t) 1, len / bins);
        auto arr = JS_NewArray (c); uint32_t k = 0;
        for (size_t i = 0; i < len; i += step)
        {
            float m = 0; for (size_t j = i; j < juce::jmin (len, i + step); ++j) m = juce::jmax (m, std::abs (x[j]));
            JS_SetPropertyUint32 (c, arr, k++, JS_NewFloat64 (c, std::round (m * 1000.0) / 1000.0));
        }
        JS_FreeValue (c, h);
        auto obj = JS_NewObject (c);
        JS_SetPropertyStr (c, obj, "step", JS_NewFloat64 (c, (double) step));
        JS_SetPropertyStr (c, obj, "peaks", arr);
        return obj;
    }

    // onsetFlux(mono Float32Array) -> {D, flux:[...]}: spectral flux exactly as core.js onsets() computes it
    // (cdp-js pvAnal: N = 1024, Hamming, hop N/8, frame start f*D - N/2; flux = sum of positive amplitude rises)
    JSValue nOnsetFlux (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 1) return JS_ThrowTypeError (c, "onsetFlux(samples)");
        size_t size = 0; JSValue h; auto* b = bytes (c, argv[0], size, h);
        const auto* x = reinterpret_cast<const float*> (b); const int64_t len = b ? (int64_t) (size / sizeof (float)) : 0;
        constexpr int N = 1024, D = N / 8, C = N / 2 + 1;
        constexpr double pi = 3.14159265358979323846;
        std::vector<double> win (N), re (N), im (N), prev (C, 0.0), amp (C);
        for (int i = 0; i < N; ++i) win[(size_t) i] = 0.54 - 0.46 * std::cos (2 * pi * i / (N - 1));
        const int64_t frames = (len + N + D - 1) / D;
        auto arr = JS_NewArray (c);
        for (int64_t f = 0; f < frames; ++f)
        {
            const int64_t start = f * D - N / 2;
            for (int i = 0; i < N; ++i) { const auto k = start + i; re[(size_t) i] = (k >= 0 && k < len ? x[k] : 0.0) * win[(size_t) i]; im[(size_t) i] = 0; }
            for (int i = 1, j = 0; i < N; ++i)   // radix-2 FFT, same order of operations as cdp-js
            {
                int bit = N >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
                if (i < j) { std::swap (re[(size_t) i], re[(size_t) j]); std::swap (im[(size_t) i], im[(size_t) j]); }
            }
            for (int L = 2; L <= N; L <<= 1)
            {
                const double ang = -2 * pi / L, wr = std::cos (ang), wi = std::sin (ang);
                for (int i = 0; i < N; i += L)
                {
                    double cr = 1, ci = 0;
                    for (int j = 0; j < L / 2; ++j)
                    {
                        const size_t a = (size_t) (i + j), bb = a + (size_t) (L / 2);
                        const double tr = re[bb] * cr - im[bb] * ci, ti = re[bb] * ci + im[bb] * cr;
                        re[bb] = re[a] - tr; im[bb] = im[a] - ti; re[a] += tr; im[a] += ti;
                        const double ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
                    }
                }
            }
            double s = 0;
            for (int k = 0; k < C; ++k)
            {
                amp[(size_t) k] = (double) (float) std::hypot (re[(size_t) k], im[(size_t) k]);   // pvAnal stores amplitudes as float32
                if (f > 0) { const double d = amp[(size_t) k] - prev[(size_t) k]; if (d > 0) s += d; }
            }
            std::swap (prev, amp);
            JS_SetPropertyUint32 (c, arr, (uint32_t) f, JS_NewFloat64 (c, s));
        }
        JS_FreeValue (c, h);
        auto obj = JS_NewObject (c);
        JS_SetPropertyStr (c, obj, "D", JS_NewInt32 (c, D));
        JS_SetPropertyStr (c, obj, "flux", arr);
        return obj;
    }

    // ---------------- SpindleNative.* ----------------

    // run(argvList, files) -> [[name, Uint8Array], ...]
    JSValue nRun (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_ThrowTypeError (c, "run(argvList, files)");
        std::vector<juce::StringArray> steps;
        for (int64_t i = 0, n = length (c, argv[0]); i < n; ++i)
        {
            auto a = JS_GetPropertyUint32 (c, argv[0], (uint32_t) i);
            juce::StringArray sa;
            for (int64_t k = 0, m = length (c, a); k < m; ++k) { auto t = JS_GetPropertyUint32 (c, a, (uint32_t) k); sa.add (str (c, t)); JS_FreeValue (c, t); }
            JS_FreeValue (c, a);
            steps.push_back (sa);
        }
        CdpRunner::Files files;
        for (int64_t i = 0, n = length (c, argv[1]); i < n; ++i)
        {
            auto pair = JS_GetPropertyUint32 (c, argv[1], (uint32_t) i);
            auto name = JS_GetPropertyUint32 (c, pair, 0), data = JS_GetPropertyUint32 (c, pair, 1);
            size_t size = 0; JSValue holder;
            auto* p = bytes (c, data, size, holder);
            files.emplace_back (str (c, name), juce::MemoryBlock (p, p ? size : 0));
            JS_FreeValue (c, holder); JS_FreeValue (c, name); JS_FreeValue (c, data); JS_FreeValue (c, pair);
        }
        auto t0 = juce::Time::getMillisecondCounter();
        auto res = self (c).cdp.run (steps, files);
        if (juce::SystemStats::getEnvironmentVariable ("SPINDLE_TRACE", {}).isNotEmpty())
            self (c).host.log ("cdp " + juce::String (steps.size()) + " steps, " + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms: " + (res.ok ? "ok" : res.error));
        if (! res.ok) return JS_ThrowPlainError (c, "%s", res.error.toRawUTF8());
        auto out = JS_NewArray (c);
        uint32_t k = 0;
        for (auto& [name, mb] : res.files)
        {
            auto pair = JS_NewArray (c);
            JS_SetPropertyUint32 (c, pair, 0, JS_NewString (c, name.toRawUTF8()));
            JS_SetPropertyUint32 (c, pair, 1, JS_NewUint8ArrayCopy (c, static_cast<const uint8_t*> (mb.getData()), mb.getSize()));
            JS_SetPropertyUint32 (c, out, k++, pair);
        }
        return out;
    }

    // runAsync(argvList, files) -> Promise<[[name, Uint8Array], ...]>; CDP runs on the pool, the JS thread stays free
    JSValue nRunAsync (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_ThrowTypeError (c, "runAsync(argvList, files)");
        auto steps = std::make_shared<std::vector<juce::StringArray>>();
        for (int64_t i = 0, n = length (c, argv[0]); i < n; ++i)
        {
            auto a = JS_GetPropertyUint32 (c, argv[0], (uint32_t) i);
            juce::StringArray sa;
            for (int64_t k = 0, m = length (c, a); k < m; ++k) { auto t = JS_GetPropertyUint32 (c, a, (uint32_t) k); sa.add (str (c, t)); JS_FreeValue (c, t); }
            JS_FreeValue (c, a);
            steps->push_back (sa);
        }
        auto files = std::make_shared<CdpRunner::Files>();
        for (int64_t i = 0, n = length (c, argv[1]); i < n; ++i)
        {
            auto pair = JS_GetPropertyUint32 (c, argv[1], (uint32_t) i);
            auto name = JS_GetPropertyUint32 (c, pair, 0), data = JS_GetPropertyUint32 (c, pair, 1);
            size_t size = 0; JSValue holder;
            auto* p = bytes (c, data, size, holder);
            files->emplace_back (str (c, name), juce::MemoryBlock (p, p ? size : 0));
            JS_FreeValue (c, holder); JS_FreeValue (c, name); JS_FreeValue (c, data); JS_FreeValue (c, pair);
        }
        JSValue funcs[2];
        auto promise = JS_NewPromiseCapability (c, funcs);
        auto& core = self (c);
        if (core.closing) { JS_FreeValue (c, funcs[0]); JS_FreeValue (c, funcs[1]); JS_FreeValue (c, promise); return JS_ThrowPlainError (c, "Spindle is closing"); }
        // the resolve/reject functions stay alive (dup'd) until the job comes back to the JS thread
        auto resolve = std::make_shared<JSValue> (funcs[0]), reject = std::make_shared<JSValue> (funcs[1]);
        core.cdpPool.addJob ([&core, steps, files, resolve, reject] {
            auto t0 = juce::Time::getMillisecondCounter();
            auto res = std::make_shared<CdpRunner::Result> (core.cdp.run (*steps, *files));
            if (juce::SystemStats::getEnvironmentVariable ("SPINDLE_TRACE", {}).isNotEmpty())
                core.host.log ("cdp " + juce::String (steps->size()) + " steps, " + juce::String (juce::Time::getMillisecondCounter() - t0) + " ms: " + (res->ok ? "ok" : res->error));
            core.post ([&core, res, resolve, reject] {
                auto* cx = core.context();
                if (cx == nullptr) return;
                JSValue arg;
                if (res->ok)
                {
                    arg = JS_NewArray (cx);
                    uint32_t k = 0;
                    for (auto& [name, mb] : res->files)
                    {
                        auto pair = JS_NewArray (cx);
                        JS_SetPropertyUint32 (cx, pair, 0, JS_NewString (cx, name.toRawUTF8()));
                        JS_SetPropertyUint32 (cx, pair, 1, JS_NewUint8ArrayCopy (cx, static_cast<const uint8_t*> (mb.getData()), mb.getSize()));
                        JS_SetPropertyUint32 (cx, arg, k++, pair);
                    }
                }
                else
                {
                    arg = JS_NewError (cx);
                    JS_SetPropertyStr (cx, arg, "message", JS_NewString (cx, res->error.toRawUTF8()));
                }
                auto r = JS_Call (cx, res->ok ? *resolve : *reject, JS_UNDEFINED, 1, &arg);
                JS_FreeValue (cx, r); JS_FreeValue (cx, arg);
                JS_FreeValue (cx, *resolve); JS_FreeValue (cx, *reject);
            });
        });
        return promise;
    }

    JSValue nStateChanged (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc >= 2) self (c).host.stateChanged (str (c, argv[0]), str (c, argv[1]));
        return JS_UNDEFINED;
    }

    JSValue nFamilies (JSContext* c, JSValueConst, int, JSValueConst*)
    {
        auto arr = JS_NewArray (c);
        uint32_t k = 0;
        for (auto& f : self (c).cdp.availableFamilies()) JS_SetPropertyUint32 (c, arr, k++, JS_NewString (c, f.toRawUTF8()));
        return arr;
    }

    // readAudio(sourceId, offsetSec, durSec) -> {sr, channels: [ArrayBuffer of float32]} | null
    JSValue nReadAudio (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 3) return JS_NULL;
        auto a = self (c).host.readAudio (str (c, argv[0]), num (c, argv[1]), num (c, argv[2]));
        if (! a || a->buffer.getNumSamples() == 0) return JS_NULL;
        auto o = JS_NewObject (c);
        JS_SetPropertyStr (c, o, "sr", JS_NewFloat64 (c, a->sampleRate));
        auto chs = JS_NewArray (c);
        for (int ch = 0; ch < a->buffer.getNumChannels(); ++ch)
            JS_SetPropertyUint32 (c, chs, (uint32_t) ch, JS_NewArrayBufferCopy (c, reinterpret_cast<const uint8_t*> (a->buffer.getReadPointer (ch)), sizeof (float) * (size_t) a->buffer.getNumSamples()));
        JS_SetPropertyStr (c, o, "channels", chs);
        return o;
    }

    /** an Audio from a JS array of typed arrays (copied) */
    AudioPtr audioFrom (JSContext* c, JSValueConst chs, double sr)
    {
        if (! JS_IsArray (chs)) return nullptr;
        Channels ch; readChannels (c, chs, ch);
        auto audio = std::make_shared<Audio>();
        audio->sampleRate = sr;
        const int n = (int) ch.ptr.size();
        audio->buffer.setSize (juce::jmax (1, n), (int) ch.frames());
        audio->buffer.clear();
        for (int i = 0; i < n; ++i)
            if (ch.ptr[(size_t) i]) audio->buffer.copyFrom (i, 0, ch.ptr[(size_t) i], (int) ch.len[(size_t) i]);
        return audio;
    }

    // publish(regionId, {sr?, channels?, key?, tail?, sourceMode?, live?, settings?, clear?})
    JSValue nPublish (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_UNDEFINED;
        Published p;
        p.regionId = str (c, argv[0]);
        auto o = argv[1];
        p.key = propStr (c, o, "key");
        if (auto t = propStr (c, o, "tail"); t.isNotEmpty()) p.tail = t;
        if (auto m = propStr (c, o, "sourceMode"); m.isNotEmpty()) p.sourceMode = m;
        auto live = JS_GetPropertyStr (c, o, "live");
        if (JS_IsObject (live))
        {
            p.hasLive = true;
            p.cutoff = (float) propNum (c, live, "cutoff", 1.0);
            p.res = (float) propNum (c, live, "res", 0.1);
            p.drive = (float) propNum (c, live, "drive", 0.0);
        }
        JS_FreeValue (c, live);
        p.settings = propStr (c, o, "settings");
        { auto cl = JS_GetPropertyStr (c, o, "clear"); p.clear = JS_ToBool (c, cl) > 0; JS_FreeValue (c, cl); }
        auto chs = JS_GetPropertyStr (c, o, "channels");
        p.render = audioFrom (c, chs, propNum (c, o, "sr", 48000));
        JS_FreeValue (c, chs);
        self (c).host.published (p);
        return JS_UNDEFINED;
    }

    // publishBank(id, {sr, pitches:[midi], layers:[[channels per pitch]]})
    JSValue nPublishBank (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 2) return JS_UNDEFINED;
        auto bank = std::make_shared<Bank>();
        bank->sampleRate = propNum (c, argv[1], "sr", 48000);
        auto ps = JS_GetPropertyStr (c, argv[1], "pitches");
        for (int64_t i = 0, n = length (c, ps); i < n; ++i) { auto v = JS_GetPropertyUint32 (c, ps, (uint32_t) i); bank->pitches.push_back ((int) num (c, v)); JS_FreeValue (c, v); }
        JS_FreeValue (c, ps);
        auto ls = JS_GetPropertyStr (c, argv[1], "layers");
        for (int64_t l = 0, nl = length (c, ls); l < nl; ++l)
        {
            auto layer = JS_GetPropertyUint32 (c, ls, (uint32_t) l);
            std::vector<AudioPtr> keys;
            for (int64_t k = 0, nk = length (c, layer); k < nk; ++k) { auto chs = JS_GetPropertyUint32 (c, layer, (uint32_t) k); keys.push_back (audioFrom (c, chs, bank->sampleRate)); JS_FreeValue (c, chs); }
            JS_FreeValue (c, layer);
            if (keys.size() == bank->pitches.size()) bank->layers.push_back (std::move (keys));
        }
        JS_FreeValue (c, ls);
        if (! bank->layers.empty()) self (c).host.publishedBank (str (c, argv[0]), bank);
        return JS_UNDEFINED;
    }

    // readWavFile(path) -> {sr, channels:[Float32Array]} | null  (linked audio from another Spindle plug-in)
    JSValue nReadWavFile (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc < 1) return JS_NULL;
        juce::MemoryBlock mb;
        if (! juce::File (str (c, argv[0])).loadFileAsData (mb) || mb.getSize() < 44) return JS_NULL;
        auto bytesVal = JS_NewUint8ArrayCopy (c, static_cast<const uint8_t*> (mb.getData()), mb.getSize());
        auto r = nWavDecode (c, JS_UNDEFINED, 1, &bytesVal);
        JS_FreeValue (c, bytesVal);
        if (JS_IsException (r)) { JS_FreeValue (c, JS_GetException (c)); return JS_NULL; }
        return r;
    }

    // linkPublish(id, metaJson, dryAudio|null, dryKey, processedAudio|null, processedKey)
    JSValue nLinkPublish (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        auto* hub = self (c).links.load();
        if (hub == nullptr || argc < 6) return JS_UNDEFINED;
        auto audioOf = [c] (JSValueConst a) -> AudioPtr {
            if (! JS_IsObject (a)) return nullptr;
            auto chs = JS_GetPropertyStr (c, a, "channels");
            auto r = audioFrom (c, chs, propNum (c, a, "sr", 48000));
            JS_FreeValue (c, chs);
            return r;
        };
        // audio is only copied out of JS when its key changed (the hub knows what it wrote last)
        const auto id = str (c, argv[0]), dryKey = str (c, argv[3]), procKey = str (c, argv[5]);
        hub->publish (id, str (c, argv[1]),
                      [&] { return audioOf (argv[2]); }, dryKey,
                      [&] { return audioOf (argv[4]); }, procKey);
        return JS_UNDEFINED;
    }

    JSValue nLinkRemove (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (auto* hub = self (c).links.load(); hub != nullptr && argc >= 1) hub->remove (str (c, argv[0]));
        return JS_UNDEFINED;
    }

    JSValue nStatus (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc >= 4) self (c).host.statusChanged (str (c, argv[0]), str (c, argv[1]), str (c, argv[2]), num (c, argv[3], -1));
        return JS_UNDEFINED;
    }

    JSValue nEvent (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc >= 1) self (c).host.jsEvent (str (c, argv[0]));
        return JS_UNDEFINED;
    }

    JSValue nLog (JSContext* c, JSValueConst, int argc, JSValueConst* argv)
    {
        if (argc >= 1) self (c).host.log (str (c, argv[0]));
        return JS_UNDEFINED;
    }
} // namespace

JsCore::JsCore (Host& h, CdpRunner& r, std::vector<Script> s, double sr)
    : juce::Thread ("Spindle core"), host (h), cdp (r), scripts (std::move (s)), sampleRate (sr)
{
    startThread (juce::Thread::Priority::low);
}

JsCore::~JsCore()
{
    // no new CDP jobs from here on; running ones finish (or time out) and hand their results back
    // to the still-running JS thread, which frees them; then the thread stops; then anything that
    // slipped in meanwhile is waited for while the queue it posts to still exists
    closing = true;
    cdpPool.removeAllJobs (true, 30000);
    signalThreadShouldExit();
    wake.signal();
    stopThread (20000);
    cdpPool.removeAllJobs (true, 30000);
}

void JsCore::post (std::function<void()> fn)
{
    { const juce::ScopedLock sl (lock); queue.push_back (std::move (fn)); }
    wake.signal();
}

juce::String JsCore::call (std::function<juce::String()> fn, int timeoutMs)
{
    if (juce::Thread::getCurrentThreadId() == getThreadId()) return fn();
    auto done = std::make_shared<juce::WaitableEvent>();
    auto result = std::make_shared<juce::String>();
    post ([fn, done, result] { *result = fn(); done->signal(); });
    if (! done->wait (timeoutMs)) return {};
    return *result;
}

juce::String JsCore::takeException()
{
    auto e = JS_GetException (ctx);
    juce::String msg = str (ctx, e);
    auto stack = JS_GetPropertyStr (ctx, e, "stack");
    if (! JS_IsUndefined (stack)) msg << "\n" << str (ctx, stack);
    JS_FreeValue (ctx, stack);
    JS_FreeValue (ctx, e);
    return msg;
}

juce::String JsCore::invoke (const char* name, const juce::StringArray& args)
{
    if (! ctx) return {};
    auto global = JS_GetGlobalObject (ctx);
    auto api = JS_GetPropertyStr (ctx, global, "__spindle");
    auto fn = JS_GetPropertyStr (ctx, api, name);
    std::vector<JSValue> av;
    for (auto& a : args) av.push_back (JS_NewString (ctx, a.toRawUTF8()));
    auto r = JS_Call (ctx, fn, api, (int) av.size(), av.data());
    juce::String out;
    if (JS_IsException (r)) host.log ("JS error in __spindle." + juce::String (name) + ": " + takeException());
    else if (! JS_IsUndefined (r) && ! JS_IsNull (r)) out = str (ctx, r);
    for (auto& v : av) JS_FreeValue (ctx, v);
    JS_FreeValue (ctx, r); JS_FreeValue (ctx, fn); JS_FreeValue (ctx, api); JS_FreeValue (ctx, global);
    pump();
    return out;
}

bool JsCore::boot()
{
    rt = JS_NewRuntime();
    JS_SetMaxStackSize (rt, 8 * 1024 * 1024);
    ctx = JS_NewContext (rt);
    JS_SetContextOpaque (ctx, this);

    auto global = JS_GetGlobalObject (ctx);
    auto native = JS_NewObject (ctx);
    JS_SetPropertyStr (ctx, native, "run", JS_NewCFunction (ctx, nRun, "run", 2));
    JS_SetPropertyStr (ctx, native, "runAsync", JS_NewCFunction (ctx, nRunAsync, "runAsync", 2));
    JS_SetPropertyStr (ctx, native, "stateChanged", JS_NewCFunction (ctx, nStateChanged, "stateChanged", 2));
    JS_SetPropertyStr (ctx, native, "families", JS_NewCFunction (ctx, nFamilies, "families", 0));
    JS_SetPropertyStr (ctx, native, "wavEncode", JS_NewCFunction (ctx, nWavEncode, "wavEncode", 1));
    JS_SetPropertyStr (ctx, native, "wavDecode", JS_NewCFunction (ctx, nWavDecode, "wavDecode", 1));
    JS_SetPropertyStr (ctx, native, "finalise", JS_NewCFunction (ctx, nFinalise, "finalise", 2));
    JS_SetPropertyStr (ctx, native, "peaks", JS_NewCFunction (ctx, nPeaks, "peaks", 2));
    JS_SetPropertyStr (ctx, native, "onsetFlux", JS_NewCFunction (ctx, nOnsetFlux, "onsetFlux", 1));
    JS_SetPropertyStr (ctx, native, "readAudio", JS_NewCFunction (ctx, nReadAudio, "readAudio", 3));
    JS_SetPropertyStr (ctx, native, "publish", JS_NewCFunction (ctx, nPublish, "publish", 2));
    JS_SetPropertyStr (ctx, native, "publishBank", JS_NewCFunction (ctx, nPublishBank, "publishBank", 2));
    JS_SetPropertyStr (ctx, native, "readWavFile", JS_NewCFunction (ctx, nReadWavFile, "readWavFile", 1));
    JS_SetPropertyStr (ctx, native, "linkPublish", JS_NewCFunction (ctx, nLinkPublish, "linkPublish", 6));
    JS_SetPropertyStr (ctx, native, "linkRemove", JS_NewCFunction (ctx, nLinkRemove, "linkRemove", 1));
    JS_SetPropertyStr (ctx, native, "status", JS_NewCFunction (ctx, nStatus, "status", 4));
    JS_SetPropertyStr (ctx, native, "event", JS_NewCFunction (ctx, nEvent, "event", 1));
    JS_SetPropertyStr (ctx, native, "log", JS_NewCFunction (ctx, nLog, "log", 1));
    JS_SetPropertyStr (ctx, global, "SpindleNative", native);
    JS_FreeValue (ctx, global);

    for (auto& [name, src] : scripts)
    {
        auto utf8 = src.toStdString();
        auto r = JS_Eval (ctx, utf8.c_str(), utf8.size(), name.toRawUTF8(), JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException (r))
        {
            const juce::ScopedLock sl (lock);
            startupError = "loading " + name + ": " + takeException();
            host.log (startupError);
            return false;
        }
        JS_FreeValue (ctx, r);
    }
    return true;
}

void JsCore::pump()
{
    for (;;)
    {
        JSContext* c = nullptr;
        auto r = JS_ExecutePendingJob (rt, &c);
        if (r <= 0)
        {
            if (r < 0 && c) host.log ("JS job error: " + takeException());
            break;
        }
    }
}

void JsCore::run()
{
    t0 = juce::Time::getMillisecondCounter();
    if (boot())
    {
        auto name = invoke ("init", { "{\"sampleRate\":" + juce::String (sampleRate) + "}" });
        { const juce::ScopedLock sl (lock); engineName = name; }
        ready = true;
    }

    while (! threadShouldExit())
    {
        std::deque<std::function<void()>> work;
        { const juce::ScopedLock sl (lock); work.swap (queue); }
        for (auto& fn : work)
        {
            if (! ready) continue;
            fn();
            pump();
        }
        if (ready)
        {
            auto pending = invoke ("tick", { juce::String ((double) (juce::Time::getMillisecondCounter() - t0)) });
            pump();
            wake.wait (pending.getIntValue() > 0 ? 10 : 50);
        }
        else
            wake.wait (100);
    }

    { const juce::ScopedLock sl (lock); queue.clear(); }   // work posted during shutdown is dropped
    if (ctx) { JS_FreeContext (ctx); ctx = nullptr; }
    if (rt) { JS_FreeRuntime (rt); rt = nullptr; }
}
} // namespace spindle
