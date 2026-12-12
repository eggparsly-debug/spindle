#pragma once
#include <cmath>
#include <algorithm>

namespace spindle
{
/** The "live stage" from the prototype (plugin.js LiveStage): a state-variable low-pass with
    resonance plus tanh drive, run in real time after the render — so turning these knobs never
    needs a re-render. Same maths as the JS, per channel. */
class LiveStage
{
public:
    void reset() { for (auto& z : state) z[0] = z[1] = 0; }

    void process (float* const* ch, int numChannels, int n, double sr, float cut, float res, float drv)
    {
        if (cut >= 0.999f && drv <= 0.001f) return;
        const double fc = 40.0 * std::pow (18000.0 / 40.0, (double) cut);
        constexpr double pi = 3.14159265358979323846;
        const double g = std::tan (pi * std::min (fc, sr * 0.45) / sr), k = 2.0 - 1.94 * res;
        const double a1 = 1.0 / (1.0 + g * (g + k)), a2 = g * a1, a3 = g * a2, d = 1.0 + drv * 9.0, dn = std::tanh (d);
        for (int c = 0; c < std::min (numChannels, 2); ++c)
        {
            double ic1 = state[c][0], ic2 = state[c][1];
            auto* x = ch[c];
            for (int i = 0; i < n; ++i)
            {
                double v0 = x[i];
                if (cut < 0.999f)
                {
                    const double v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
                    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; v0 = v2;
                }
                x[i] = (float) (drv > 0.001f ? std::tanh (v0 * d) / dn : v0);
            }
            state[c][0] = ic1; state[c][1] = ic2;
        }
    }

private:
    double state[2][2] {};
};
} // namespace spindle
