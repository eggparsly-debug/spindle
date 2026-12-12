#include "Scripts.h"
#include "SpindleScripts.h"

namespace spindle
{
static juce::String resource (const char* original)
{
    for (int i = 0; i < SpindleScripts::namedResourceListSize; ++i)
        if (juce::String (SpindleScripts::originalFilenames[i]) == original)
        {
            int size = 0;
            auto* data = SpindleScripts::getNamedResource (SpindleScripts::namedResourceList[i], size);
            return juce::String::fromUTF8 (data, size);
        }
    jassertfalse;
    return {};
}

std::vector<JsCore::Script> coreScripts()
{
    std::vector<JsCore::Script> s;
    for (auto* f : { "runtime.js", "specs.js", "core.js", "cdp-js.js", "engine.js", "plugin.js" })
        s.emplace_back (f, resource (f));
    return s;
}
} // namespace spindle
