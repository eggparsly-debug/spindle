#include "JsCore.h"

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

    // publish(regionId, {sr?, channels?, key?, tail?, sourceMode?, live?})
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
        auto chs = JS_GetPropertyStr (c, o, "channels");
        if (JS_IsArray (chs))
        {
            auto audio = std::make_shared<Audio>();
            audio->sampleRate = propNum (c, o, "sr", 48000);
            auto n = (int) length (c, chs);
            std::vector<std::pair<const float*, size_t>> ptrs; std::vector<JSValue> holders, vals;
            size_t frames = 0;
            for (int i = 0; i < n; ++i)
            {
                auto v = JS_GetPropertyUint32 (c, chs, (uint32_t) i);
                size_t size = 0; JSValue h;
                auto* b = bytes (c, v, size, h);
                ptrs.emplace_back (reinterpret_cast<const float*> (b), size / sizeof (float));
                frames = juce::jmax (frames, size / sizeof (float));
                holders.push_back (h); vals.push_back (v);
            }
            audio->buffer.setSize (juce::jmax (1, n), (int) frames);
            audio->buffer.clear();
            for (int i = 0; i < n; ++i)
                if (ptrs[(size_t) i].first) audio->buffer.copyFrom (i, 0, ptrs[(size_t) i].first, (int) ptrs[(size_t) i].second);
            for (auto& h : holders) JS_FreeValue (c, h);
            for (auto& v : vals) JS_FreeValue (c, v);
            p.render = audio;
        }
        JS_FreeValue (c, chs);
        self (c).host.published (p);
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
    cdpPool.removeAllJobs (true, 30000);   // running CDP processes finish (or time out) first
    signalThreadShouldExit();
    wake.signal();
    stopThread (20000);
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
    JS_SetPropertyStr (ctx, native, "readAudio", JS_NewCFunction (ctx, nReadAudio, "readAudio", 3));
    JS_SetPropertyStr (ctx, native, "publish", JS_NewCFunction (ctx, nPublish, "publish", 2));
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
