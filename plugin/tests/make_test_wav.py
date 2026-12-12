"""Writes a 4 s stereo test clip: a pitched, vowel-ish line over a pulse, for the core test."""
import math, struct, sys, wave

sr = 48000
n = sr * 4
frames = bytearray()
ph = 0.0
for i in range(n):
    t = i / sr
    f = 170 * 2 ** ([0, 3, 7, 5][int(t * 2) % 4] / 12)
    ph += f / sr
    x = sum(math.sin(2 * math.pi * ph * h) / h for h in range(1, 9))
    env = min(1.0, (t % 0.5) * 40) if (t % 0.5) < 0.42 else 0.0
    drum = math.sin(i / 9) * math.exp(-(t % 0.5) * 25) * 0.6
    l, r = 0.3 * x * env + drum, 0.28 * x * env + drum
    frames += struct.pack('<hh', int(max(-1, min(1, l)) * 30000), int(max(-1, min(1, r)) * 30000))
with wave.open(sys.argv[1] if len(sys.argv) > 1 else 'test.wav', 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr); w.writeframes(bytes(frames))
