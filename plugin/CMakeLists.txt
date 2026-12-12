cmake_minimum_required (VERSION 3.22)
project (Spindle VERSION 0.1.0 LANGUAGES C CXX)

# ---------------------------------------------------------------------------
# Spindle VST3 + ARA2 Region FX
#
#   cmake -B build -DCMAKE_BUILD_TYPE=Release
#   cmake --build build --config Release --target Spindle_VST3
#
# Dependencies are fetched automatically. To use local checkouts instead:
#   -DSPINDLE_JUCE_DIR=… -DSPINDLE_ARA_SDK_DIR=… -DSPINDLE_QUICKJS_DIR=…
# ---------------------------------------------------------------------------
set (CMAKE_CXX_STANDARD 17)
set (CMAKE_CXX_STANDARD_REQUIRED ON)
set (CMAKE_POSITION_INDEPENDENT_CODE ON)
if (MSVC)
    set (CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")   # static CRT: nothing extra to install
    add_compile_options ("$<$<COMPILE_LANGUAGE:CXX>:/utf-8>")                    # sources are UTF-8 (UI strings)
endif()

option (SPINDLE_BUILD_PLUGIN "Build the VST3 plugin" ON)
option (SPINDLE_BUILD_TESTS "Build the headless core test" ON)
set (SPINDLE_JUCE_DIR "" CACHE PATH "Local JUCE checkout (empty = download 8.0.15)")
set (SPINDLE_ARA_SDK_DIR "" CACHE PATH "Local ARA_SDK checkout (empty = download 2.3.0)")
set (SPINDLE_QUICKJS_DIR "" CACHE PATH "Local quickjs-ng checkout (empty = download v0.18.0)")

include (FetchContent)
set (FETCHCONTENT_QUIET OFF)

# ---- JUCE ----
if (SPINDLE_JUCE_DIR)
    add_subdirectory ("${SPINDLE_JUCE_DIR}" JUCE)
else()
    FetchContent_Declare (JUCE GIT_REPOSITORY https://github.com/juce-framework/JUCE.git GIT_TAG 8.0.15 GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable (JUCE)
endif()

# ---- ARA SDK ----
if (NOT SPINDLE_ARA_SDK_DIR)
    FetchContent_Declare (ARA_SDK GIT_REPOSITORY https://github.com/Celemony/ARA_SDK.git GIT_TAG releases/2.3.0
                          GIT_SHALLOW TRUE GIT_SUBMODULES_RECURSE TRUE)
    FetchContent_GetProperties (ARA_SDK)
    if (NOT ara_sdk_POPULATED)
        FetchContent_Populate (ARA_SDK)
    endif()
    set (SPINDLE_ARA_SDK_DIR "${ara_sdk_SOURCE_DIR}")
endif()
juce_set_ara_sdk_path ("${SPINDLE_ARA_SDK_DIR}")

# ---- QuickJS (quickjs-ng) ----
set (QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set (QJS_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
if (SPINDLE_QUICKJS_DIR)
    add_subdirectory ("${SPINDLE_QUICKJS_DIR}" quickjs EXCLUDE_FROM_ALL)
else()
    FetchContent_Declare (quickjs GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git GIT_TAG v0.18.0 GIT_SHALLOW TRUE)
    FetchContent_GetProperties (quickjs)
    if (NOT quickjs_POPULATED)
        FetchContent_Populate (quickjs)
        add_subdirectory ("${quickjs_SOURCE_DIR}" "${quickjs_BINARY_DIR}" EXCLUDE_FROM_ALL)
    endif()
endif()

# ---- the prototype's JS is the plugin's engine: embed it ----
set (PROTO "${CMAKE_CURRENT_SOURCE_DIR}/../prototype")
juce_add_binary_data (SpindleScripts NAMESPACE SpindleScripts HEADER_NAME SpindleScripts.h SOURCES
    js/runtime.js
    ${PROTO}/spindle/engine/specs.js
    ${PROTO}/spindle/core/core.js
    ${PROTO}/spindle/engine/cdp-js.js
    ${PROTO}/spindle/engine/engine.js
    ${PROTO}/spindle/plugin.js)

set (SPINDLE_CORE_SOURCES
    src/CdpRunner.cpp src/CdpRunner.h
    src/ChildProcessRunner.cpp src/ChildProcessRunner.h
    src/JsCore.cpp src/JsCore.h
    src/LinkHub.cpp src/LinkHub.h
    src/Scripts.cpp src/Scripts.h
    src/Settings.h)

# ---------------------------------------------------------------------------
if (SPINDLE_BUILD_TESTS)
    juce_add_console_app (SpindleCoreTest PRODUCT_NAME "spindle-core-test")
    target_sources (SpindleCoreTest PRIVATE tests/CoreTest.cpp ${SPINDLE_CORE_SOURCES})
    target_include_directories (SpindleCoreTest PRIVATE src)
    target_compile_definitions (SpindleCoreTest PRIVATE JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0)
    target_link_libraries (SpindleCoreTest PRIVATE SpindleScripts qjs
        juce::juce_core juce::juce_audio_basics juce::juce_audio_formats
        juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)

    juce_add_console_app (SpindleSynthTest PRODUCT_NAME "spindle-synth-test")
    target_sources (SpindleSynthTest PRIVATE tests/SynthTest.cpp src/SynthEngine.cpp src/SynthEngine.h ${SPINDLE_CORE_SOURCES})
    target_include_directories (SpindleSynthTest PRIVATE src)
    target_compile_definitions (SpindleSynthTest PRIVATE JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0)
    target_link_libraries (SpindleSynthTest PRIVATE SpindleScripts qjs
        juce::juce_core juce::juce_audio_basics juce::juce_audio_formats
        juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)

    # loads the built VST3s like a host would (run it on the built bundles)
    juce_add_console_app (SpindleHostSmoke PRODUCT_NAME "spindle-host-smoke")
    target_sources (SpindleHostSmoke PRIVATE tests/HostSmoke.cpp)
    target_compile_definitions (SpindleHostSmoke PRIVATE JUCE_PLUGINHOST_VST3=1 JUCE_MODAL_LOOPS_PERMITTED=1 JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0)
    target_link_libraries (SpindleHostSmoke PRIVATE juce::juce_audio_processors juce::juce_gui_basics
        juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
endif()

# ---------------------------------------------------------------------------
if (SPINDLE_BUILD_PLUGIN)
    juce_add_binary_data (SpindleWeb NAMESPACE SpindleWeb HEADER_NAME SpindleWeb.h SOURCES
        web/editor.html
        web/bridge.js
        ${PROTO}/spindle/ui.js
        ${PROTO}/spindle/spindle.css
        ${PROTO}/spindle/engine/specs.js
        ${PROTO}/spindle/core/core.js)

    juce_add_plugin (Spindle
        COMPANY_NAME "Spindle"
        COMPANY_WEBSITE "https://github.com/eggparsly-debug/spindle"
        COMPANY_EMAIL ""
        VERSION 0.1.0
        BUNDLE_ID "org.spindle.spindle"
        PLUGIN_MANUFACTURER_CODE Spdl
        PLUGIN_CODE Spd1
        FORMATS VST3
        PRODUCT_NAME "Spindle"
        IS_SYNTH FALSE
        NEEDS_MIDI_INPUT FALSE
        IS_ARA_EFFECT TRUE
        NEEDS_WEBVIEW2 TRUE
        NEEDS_WEB_BROWSER TRUE
        VST3_CATEGORIES Fx
        COPY_PLUGIN_AFTER_BUILD FALSE)

    target_sources (Spindle PRIVATE
        src/PluginProcessor.cpp src/PluginProcessor.h
        src/Document.cpp src/Document.h
        src/PlaybackRenderer.cpp src/PlaybackRenderer.h
        src/Editor.cpp src/Editor.h
        src/WebPanel.cpp src/WebPanel.h
        src/LiveStage.h
        ${SPINDLE_CORE_SOURCES})
    target_include_directories (Spindle PRIVATE src)
    target_compile_definitions (Spindle PUBLIC
        JUCE_WEB_BROWSER=1
        JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0)
    target_link_libraries (Spindle PRIVATE SpindleScripts SpindleWeb qjs
        juce::juce_audio_utils juce::juce_gui_extra
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_lto_flags juce::juce_recommended_warning_flags)

    # ---- Spindle Synthside: the instrument (VSTi). Same JS, same CDP, its own binary. ----
    juce_add_plugin (SpindleSynthside
        COMPANY_NAME "Spindle"
        COMPANY_WEBSITE "https://github.com/eggparsly-debug/spindle"
        COMPANY_EMAIL ""
        VERSION 0.1.0
        BUNDLE_ID "org.spindle.synthside"
        PLUGIN_MANUFACTURER_CODE Spdl
        PLUGIN_CODE Spd2
        FORMATS VST3
        PRODUCT_NAME "Spindle Synthside"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        NEEDS_WEBVIEW2 TRUE
        NEEDS_WEB_BROWSER TRUE
        VST3_CATEGORIES Instrument Synth
        COPY_PLUGIN_AFTER_BUILD FALSE)

    target_sources (SpindleSynthside PRIVATE
        src/SynthProcessor.cpp src/SynthProcessor.h
        src/SynthEngine.cpp src/SynthEngine.h
        src/SynthEditor.cpp src/SynthEditor.h
        src/WebPanel.cpp src/WebPanel.h
        src/LiveStage.h
        ${SPINDLE_CORE_SOURCES})
    target_include_directories (SpindleSynthside PRIVATE src)
    target_compile_definitions (SpindleSynthside PUBLIC
        JUCE_WEB_BROWSER=1
        JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0)
    target_link_libraries (SpindleSynthside PRIVATE SpindleScripts SpindleWeb qjs
        juce::juce_audio_utils juce::juce_gui_extra
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_lto_flags juce::juce_recommended_warning_flags)
endif()
