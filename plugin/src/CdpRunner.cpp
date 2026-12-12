#include "CdpRunner.h"
#include "ChildProcessRunner.h"

namespace spindle
{
static juce::String exeSuffix()
{
   #if JUCE_WINDOWS
    return ".exe";
   #else
    return {};
   #endif
}

static bool looksLikeCdp (const juce::File& f)
{
    return f.isDirectory() && (f.getChildFile ("distort" + exeSuffix()).existsAsFile() || f.getChildFile ("pvoc" + exeSuffix()).existsAsFile());
}

juce::File CdpRunner::findDefaultFolder()
{
    juce::Array<juce::File> candidates;
    auto env = juce::SystemStats::getEnvironmentVariable ("SPINDLE_CDP_DIR", {});
    if (env.isNotEmpty()) candidates.add (juce::File (env));

    // a "cdp" folder shipped next to the plugin binary (inside the .vst3 bundle on Windows)
    auto me = juce::File::getSpecialLocation (juce::File::currentExecutableFile);
    for (auto d = me.getParentDirectory(); d.exists() && d != d.getParentDirectory(); d = d.getParentDirectory())
    {
        candidates.add (d.getChildFile ("cdp"));
        candidates.add (d.getChildFile ("Resources").getChildFile ("cdp"));
        if (d.getFileExtension() == ".vst3") break;
    }

   #if JUCE_WINDOWS
    for (auto drive : { "C:", "D:" })
    {
        candidates.add (juce::File (juce::String (drive) + "\\CDPR8\\_cdp\\_cdprogs"));
        candidates.add (juce::File (juce::String (drive) + "\\CDPR7\\_cdp\\_cdprogs"));
        candidates.add (juce::File (juce::String (drive) + "\\cdpr8\\_cdp\\_cdprogs"));
    }
    auto appData = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory);
    candidates.add (appData.getChildFile ("SoundThread").getChildFile ("cdp"));
    candidates.add (juce::File::getSpecialLocation (juce::File::globalApplicationsDirectory).getChildFile ("SoundThread").getChildFile ("cdp"));
   #else
    auto home = juce::File::getSpecialLocation (juce::File::userHomeDirectory);
    candidates.add (home.getChildFile ("cdpr8/_cdp/_cdprogs"));
    candidates.add (home.getChildFile ("CDPR8/_cdp/_cdprogs"));
    candidates.add (juce::File ("/usr/local/cdp"));
   #endif

    for (auto& c : candidates)
        if (looksLikeCdp (c)) return c;
    return {};
}

CdpRunner::CdpRunner() : folder (findDefaultFolder()) {}

void CdpRunner::setCdpFolder (const juce::File& f)
{
    const juce::ScopedLock sl (lock);
    folder = f; familiesValid = false;
}

juce::File CdpRunner::getCdpFolder() const { const juce::ScopedLock sl (lock); return folder; }

juce::File CdpRunner::programFile (const juce::String& family) const
{
    const juce::ScopedLock sl (lock);
    return folder.getChildFile (family + exeSuffix());
}

juce::StringArray CdpRunner::availableFamilies() const
{
    const juce::ScopedLock sl (lock);
    if (! familiesValid)
    {
        familiesCache.clear();
        if (folder.isDirectory())
            for (auto& f : folder.findChildFiles (juce::File::findFiles, false, "*" + exeSuffix()))
                if (exeSuffix().isNotEmpty() || ! f.getFileName().containsChar ('.'))
                    familiesCache.add (f.getFileNameWithoutExtension());
        familiesCache.sort (true);
        familiesValid = true;
    }
    return familiesCache;
}

juce::String CdpRunner::describe() const
{
    auto fams = availableFamilies();
    if (fams.isEmpty()) return "CDP8 not found: set the CDP folder";
    return "CDP8 (native), " + juce::String (fams.size()) + " programs";
}

static juce::String cleanLog (const juce::String& log)
{
    juce::StringArray lines, keep;
    lines.addLines (log);
    for (auto l : lines)
    {
        l = l.trim();
        if (l.isEmpty() || l.startsWith ("CDP Release") || l.startsWith ("INFO:")) continue;
        if (l.matchesWildcard ("* min * sec*", true) && l.length() < 40) continue;
        keep.add (l);
    }
    while (keep.size() > 4) keep.remove (0);
    return keep.joinIntoString (" · ");
}

CdpRunner::Result CdpRunner::run (const std::vector<juce::StringArray>& steps, const Files& inputs, int timeoutMs)
{
    Result res;
    auto scratch = juce::File::getSpecialLocation (juce::File::tempDirectory)
                       .getChildFile ("spindle")
                       .getChildFile (juce::Uuid().toString());
    if (! scratch.createDirectory())
    {
        res.error = "could not create a scratch folder in " + scratch.getParentDirectory().getFullPathName();
        return res;
    }

    for (auto& [name, data] : inputs)
        scratch.getChildFile (name).replaceWithData (data.getData(), data.getSize());

    // CDP finds its files relative to the working directory (and some programs write scratch
    // files there), so every step runs with the scratch folder as its working directory.
    for (auto& argv : steps)
    {
        if (argv.isEmpty()) continue;
        auto exe = programFile (argv[0]);
        if (! exe.existsAsFile())
        {
            res.error = "CDP program not found: " + exe.getFullPathName();
            scratch.deleteRecursively();
            return res;
        }

        juce::StringArray args;
        args.add (exe.getFullPathName());
        for (int i = 1; i < argv.size(); ++i) args.add (argv[i]);
        auto pr = runProcess (args, scratch, timeoutMs);
        if (! pr.started)
        {
            res.error = "could not start " + exe.getFullPathName() + (pr.output.isNotEmpty() ? " (" + pr.output + ")" : juce::String());
            scratch.deleteRecursively();
            return res;
        }
        if (pr.timedOut)
        {
            res.error = "CDP timed out  [" + argv.joinIntoString (" ") + "]";
            scratch.deleteRecursively();
            return res;
        }
        auto code = pr.exitCode; auto log = pr.output;
        if (code != 0)
        {
            auto msg = cleanLog (log);
            res.error = (msg.isNotEmpty() ? msg : "CDP exited with " + juce::String (code)) + "  [" + argv.joinIntoString (" ") + "]";
            scratch.deleteRecursively();
            return res;
        }
    }

    for (auto& f : scratch.findChildFiles (juce::File::findFiles, false))
    {
        juce::MemoryBlock mb;
        f.loadFileAsData (mb);
        res.files.emplace_back (f.getFileName(), std::move (mb));
    }
    scratch.deleteRecursively();
    res.ok = true;
    return res;
}
} // namespace spindle
