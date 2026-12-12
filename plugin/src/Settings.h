#pragma once
#include <juce_data_structures/juce_data_structures.h>

namespace spindle
{
/** Settings both Spindle plug-ins share (e.g. the CDP folder): <user app data>/Spindle/Spindle.settings */
inline juce::PropertiesFile& sharedSettings()
{
    static juce::PropertiesFile props ([] {
        juce::PropertiesFile::Options o;
        o.applicationName = "Spindle";
        o.filenameSuffix = ".settings";
        o.folderName = "Spindle";
        o.osxLibrarySubFolder = "Application Support";
        return o;
    }());
    return props;
}
} // namespace spindle
