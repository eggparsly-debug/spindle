#pragma once
#include "JsCore.h"

namespace spindle
{
/** The JS the core runs, in load order: runtime.js first (timers, polyfills), then the
    prototype's specs, core, JS ports, engine and plugin — embedded at build time. */
std::vector<JsCore::Script> coreScripts();
} // namespace spindle
