#include "LinkHub.h"

#if JUCE_WINDOWS
 #include <process.h>
 static int processId() { return _getpid(); }
#else
 #include <unistd.h>
 static int processId() { return (int) getpid(); }
#endif

namespace spindle
{
juce::File LinkHub::folder()
{
    return juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("spindle-link").getChildFile (juce::String (processId()));
}

juce::String LinkHub::safeName (const juce::String& id)
{
    return juce::File::createLegalFileName (id).replaceCharacters (" .", "__").substring (0, 80) + "-" + juce::String::toHexString (id.hashCode64());
}

LinkHub::LinkHub (juce::String ownerName, std::function<void (const juce::String&)> cb)
    : juce::Thread ("Spindle links"), owner (std::move (ownerName)), onChange (std::move (cb))
{
    auto dir = folder();
    dir.createDirectory();
    // folders left by earlier host sessions (other process ids) are cleaned up after a day
    for (auto& old : dir.getParentDirectory().findChildFiles (juce::File::findDirectories, false))
        if (old != dir && old.getLastModificationTime() < juce::Time::getCurrentTime() - juce::RelativeTime::days (1))
            old.deleteRecursively();
    startThread (juce::Thread::Priority::low);
}

LinkHub::~LinkHub()
{
    stopThread (2000);
    juce::StringArray ids;
    { const juce::ScopedLock sl (lock); for (auto& [id, m] : mine) ids.add (id); }
    for (auto& id : ids) remove (id);
    auto dir = folder();
    if (dir.getNumberOfChildFiles (juce::File::findFilesAndDirectories) == 0) dir.deleteFile();   // last one out tidies up
}

bool LinkHub::writeWav (const juce::File& f, const Audio& a)
{
    const auto n = (size_t) a.buffer.getNumSamples(), k = (size_t) juce::jmax (1, a.buffer.getNumChannels()), data = n * k * 4;
    juce::MemoryOutputStream out (44 + data);
    out.write ("RIFF", 4); out.writeInt ((int) (36 + data)); out.write ("WAVEfmt ", 8);
    out.writeInt (16); out.writeShort (3); out.writeShort ((short) k); out.writeInt ((int) a.sampleRate);
    out.writeInt ((int) (a.sampleRate * (double) k * 4)); out.writeShort ((short) (k * 4)); out.writeShort (32);
    out.write ("data", 4); out.writeInt ((int) data);
    for (size_t i = 0; i < n; ++i)
        for (size_t c = 0; c < k; ++c)
            out.writeFloat (c < (size_t) a.buffer.getNumChannels() ? a.buffer.getSample ((int) c, (int) i) : 0.0f);
    auto tmp = f.getSiblingFile (f.getFileName() + ".part");
    if (! tmp.replaceWithData (out.getData(), out.getDataSize())) return false;
    return tmp.moveFileTo (f);
}

void LinkHub::publish (const juce::String& id, const juce::String& metaJson,
                       const std::function<AudioPtr()>& dry, const juce::String& dryKey,
                       const std::function<AudioPtr()>& processed, const juce::String& processedKey)
{
    auto dir = folder();
    dir.createDirectory();
    const auto base = safeName (id);
    const juce::ScopedLock sl (lock);
    auto& m = mine[id];

    // audio: rewrite a take only when its key changed; each version gets a new file name, so a
    // reader that is halfway through the old one is never disturbed
    auto update = [&] (const std::function<AudioPtr()>& get, const juce::String& key, juce::String& haveKey, juce::File& file, const char* tag) {
        if (key.isEmpty()) { if (file != juce::File()) file.deleteFile(); file = juce::File(); haveKey = {}; return; }
        if (key == haveKey && file.existsAsFile()) return;
        auto audio = get();
        if (! audio) return;
        auto next = dir.getChildFile (base + "-" + tag + "-" + juce::String (++m.seq) + ".wav");
        if (! writeWav (next, *audio)) return;
        if (file != juce::File()) file.deleteFile();   // best effort (may still be open elsewhere)
        file = next; haveKey = key;
    };
    update (dry, dryKey, m.dryKey, m.dryFile, "dry");
    update (processed, processedKey, m.procKey, m.procFile, "proc");

    auto meta = juce::JSON::parse (metaJson);
    auto* o = meta.getDynamicObject();
    if (o == nullptr) return;
    o->setProperty ("id", id);
    o->setProperty ("owner", owner);
    auto take = [] (const juce::File& f, const juce::String& key) -> juce::var {
        if (f == juce::File()) return {};
        auto* t = new juce::DynamicObject(); t->setProperty ("path", f.getFullPathName()); t->setProperty ("key", key); return juce::var (t);
    };
    o->setProperty ("dry", take (m.dryFile, m.dryKey));
    o->setProperty ("processed", take (m.procFile, m.procKey));
    o->setProperty ("version", juce::String::toHexString ((metaJson + "|" + m.dryKey + "|" + m.procKey).hashCode64()));
    auto text = juce::JSON::toString (meta, true);
    auto file = dir.getChildFile (base + ".json"), tmp = dir.getChildFile (base + ".json.part");
    if (file.loadFileAsString() == text) return;
    if (tmp.replaceWithText (text)) tmp.moveFileTo (file);
}

void LinkHub::remove (const juce::String& id)
{
    const juce::ScopedLock sl (lock);
    auto it = mine.find (id);
    auto base = safeName (id);
    folder().getChildFile (base + ".json").deleteFile();
    if (it != mine.end())
    {
        if (it->second.dryFile != juce::File()) it->second.dryFile.deleteFile();
        if (it->second.procFile != juce::File()) it->second.procFile.deleteFile();
        mine.erase (it);
    }
}

juce::String LinkHub::scanNow()
{
    juce::Array<juce::var> items;
    auto files = folder().findChildFiles (juce::File::findFiles, false, "*.json");
    files.sort();
    for (auto& f : files)
    {
        auto v = juce::JSON::parse (f.loadFileAsString());
        if (! v.isObject() || v["owner"].toString() == owner || v["id"].toString().isEmpty()) continue;
        items.add (v);
    }
    return juce::JSON::toString (juce::var (items), true);
}

void LinkHub::run()
{
    while (! threadShouldExit())
    {
        auto list = scanNow();
        if (list != lastList) { lastList = list; if (onChange) onChange (list); }
        wait (400);
    }
}
} // namespace spindle
