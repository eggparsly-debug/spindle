/* =====================================================================
 * Spindle — CDP process specs, 1:1 with CDP8's command lines.
 *
 * Each entry is one Spindle node. `program` + `mode` + params (in order)
 * build exactly the command a CDP user would type; the usage text each
 * spec was copied from is CDP8's own (run the program with no args).
 * Shared by the UI, the JS ports (stage 1 fallback) and the real CDP8
 * WASM build, which runs these command lines verbatim.
 *
 * Spec:  program  CDP program ("distort repeat")      mode / modes  fixed or selectable mode
 *        ports    audio inputs                         domain 'time' | 'spectral' (wrapped in pvoc anal/synth)
 *        stretches  output length differs from input   st  SoundThread node id, where one exists
 * Param: name (CDP's), flag ('-c'; absent = positional), unit, min, max, def,
 *        brk (CDP accepts a breakpoint file), pitchy (MIDI notes map straight on),
 *        modes [..] (only in those modes)
 * Units: int, ratio, gain, pan, exp, ms, secs (raw seconds), semitones, hz, windows, db, midi,
 *        pos (beats on the clip timeline -> seconds), bool (a bare flag like -s), enum (options),
 *        literal (fixed token), text (free token), pitchlist (notes -> text file), pfield (notes -> CDP #HS/#HF/#THF pitch-field file),
 *        notefile (notes -> times / sequence / transposition / chord file), texdata (texture notedata), numlist, marklist (heads/tails times),
 *        beatms (beats -> milliseconds), permin (beats -> events per minute), peakrel (fraction of the input's peak), hzbeats (beats -> Hz), indur (input length, s),
 *        gen (a data file Spindle generates from the node's virtual params, e.g. tap delays, repeat lists)
 *        spec.inChans: channels CDP insists on (number or {mode: n}); spec.match: true = B trimmed to A and channels matched, 'chans' = channels only
 *        inline: an optional flag CDP expects in position (e.g. -i between positionals); prefix: '-p' etc.
 *        omit: leave the flag off when the value equals this (CDP's own default applies)
 * ===================================================================== */
(function (root) {
  const P = (name, unit, min, max, def, o = {}) => ({ name, unit, min, max, def, ...o });
  const skip = P('skipcycles', 'int', 0, 200, 0, { flag: '-s' });
  const S = {};
  const add = (key, spec) => { S[key] = { program: key, ...spec }; };

  /* ---------------- Distort: waveset ("wavecycle") processes — mono only in CDP ---------------- */
  add('distort repeat', { label: 'Waveset Repeat', group: 'Distort', ports: 1, stretches: true, st: 'distort_repeat',
    blurb: 'Repeats each group of wavecycles. Stretches time.',
    params: [P('multiplier', 'int', 2, 16, 2, { brk: true }), P('cyclecnt', 'int', 1, 64, 1, { flag: '-c', brk: true }), skip] });
  add('distort repeat2', { label: 'Waveset Repeat (no stretch)', group: 'Distort', ports: 1,
    blurb: 'Repeats wavecycle groups, skipping ahead so length is kept.',
    params: [P('multiplier', 'int', 2, 16, 3, { brk: true }), P('cyclecnt', 'int', 1, 64, 4, { flag: '-c', brk: true }), skip] });
  add('distort reverse', { label: 'Waveset Reverse', group: 'Distort', ports: 1, blurb: 'Reverses each group of wavecycles in place.',
    params: [P('cyclecnt', 'int', 1, 128, 6, { brk: true })] });
  add('distort average', { label: 'Waveset Average', group: 'Distort', ports: 1, st: 'distort_average', blurb: 'Averages waveshape over N cycles: a loss of resolution, sample-and-hold at high values.',
    params: [P('cyclecnt', 'int', 2, 200, 5, { brk: true }), P('maxwavelen', 'secs', 0.001, 1, 0.5, { flag: '-m' }), skip] });
  add('distort omit', { label: 'Waveset Omit', group: 'Distort', ports: 1, st: 'distort_omit', blurb: 'Silences A out of every B wavecycles.',
    params: [P('A', 'int', 1, 63, 2, { brk: true }), P('B', 'int', 2, 64, 5)] });
  add('distort interpolate', { label: 'Waveset Interpolate', group: 'Distort', ports: 1, stretches: true, st: 'distort_interpolate', blurb: 'Repeats wavecycles, morphing between them. Stretches time.',
    params: [P('multiplier', 'int', 2, 16, 2, { brk: true }), skip] });
  add('distort multiply', { label: 'Waveset Multiply', group: 'Distort', ports: 1, st: 'distort_multiply', blurb: 'Multiplies wavecycle frequency.',
    params: [P('N', 'int', 2, 16, 2), P('smooth', 'bool', 0, 1, 0, { flag: '-s' })] });
  add('distort divide', { label: 'Waveset Divide', group: 'Distort', ports: 1, st: 'distort_divide', blurb: 'Divides wavecycle frequency.',
    params: [P('N', 'int', 2, 16, 2), P('interp', 'bool', 0, 1, 1, { flag: '-i' })] });
  add('distort fractal', { label: 'Waveset Fractal', group: 'Distort', ports: 1, st: 'distort_fractal', blurb: 'Superimposes miniature copies of each wavecycle onto itself.',
    params: [P('scaling', 'int', 2, 64, 2, { brk: true }), P('loudness', 'gain', 0, 1, 1, { brk: true }), P('pre_attenuation', 'gain', 0.01, 1, 1, { flag: '-p' })] });
  add('distort replace', { label: 'Waveset Replace', group: 'Distort', ports: 1, st: 'distort_replace', blurb: 'The strongest wavecycle in each group replaces the others.',
    params: [P('cyclecnt', 'int', 2, 64, 2, { brk: true }), skip] });
  add('distort delete', { label: 'Waveset Delete', group: 'Distort', ports: 1, stretches: true, st: 'distort_delete_2', blurb: 'Time-contracts by deleting wavecycles.',
    modes: [[1, 'keep 1 in N'], [2, 'keep the strongest in N'], [3, 'delete the weakest in N']], mode: 2,
    params: [P('cyclecnt', 'int', 2, 64, 2, { brk: true }), skip] });
  add('distort reform', { label: 'Waveset Reform', group: 'Distort', ports: 1, st: 'distort_reform_2', blurb: 'Redraws every wavecycle as a new shape.',
    modes: [[1, 'fixed-level square'], [2, 'square'], [3, 'fixed-level triangle'], [4, 'triangle'], [5, 'inverted half-cycles'], [6, 'click stream'], [7, 'sinusoid'], [8, 'exaggerate contour']], mode: 2,
    params: [P('exaggeration', 'ratio', 0.01, 100, 2, { brk: true, modes: [8] })] });
  add('distort interact', { label: 'Waveset Interact', group: 'Distort', ports: 2, st: 'distort_interact_1', blurb: 'Two sounds: interleave their wavecycles, or impose A’s cycle lengths on B.',
    modes: [[1, 'interleave A and B'], [2, 'impose A’s lengths on B']], mode: 1, params: [] });

  /* ---------------- Modify ---------------- */
  add('modify brassage', { label: 'Brassage', group: 'Granular', ports: 1, stretches: true, mode: 6, st: 'modify_brassage_6', blurb: 'Granular reconstitution, mode 6 (full brassage).',
    params: [P('velocity', 'ratio', 0, 4, 1, { brk: true }), P('density', 'ratio', 0.1, 8, 2, { brk: true }), P('grainsize', 'ms', 4, 500, 50, { brk: true }),
      P('pitchshift', 'semitones', -24, 24, 0, { brk: true, pitchy: true }), P('amp', 'gain', 0, 1, 1, { brk: true }), P('space', 'pan', 0, 1, 0.5, { brk: true }),
      P('bsplice', 'ms', 0, 50, 5, { brk: true }), P('esplice', 'ms', 0, 50, 5, { brk: true }),
      P('range', 'ms', 0, 1000, 0, { flag: '-r', brk: true }), P('jitter', 'ratio', 0, 1, 0.5, { flag: '-j', brk: true }), P('expsplice', 'bool', 0, 1, 0, { flag: '-x' })] });
  add('modify grainpitch', { program: 'modify brassage', mode: 1, label: 'Grain Pitch Shift', group: 'Granular', ports: 1, st: 'modify_brassage_1', blurb: 'Brassage mode 1: pitch shift by grains, keeping length.',
    params: [P('pitchshift', 'semitones', -24, 24, -12, { brk: true, pitchy: true })] });
  add('modify grainstretch', { program: 'modify brassage', mode: 2, label: 'Grain Time Stretch', group: 'Granular', ports: 1, stretches: true, st: 'modify_brassage_2', blurb: 'Brassage mode 2: velocity < 1 stretches, > 1 squeezes.',
    params: [P('velocity', 'ratio', 0.05, 4, 0.5, { brk: true })] });
  add('modify granulate', { program: 'modify brassage', mode: 5, label: 'Granulate', group: 'Granular', ports: 1, st: 'modify_brassage_5', blurb: 'Brassage mode 5: density below 1 leaves gaps between grains.',
    params: [P('density', 'ratio', 0.05, 8, 0.6, { brk: true })] });
  add('modify speed', { mode: 2, label: 'Tape Speed', group: 'Pitch & time', ports: 1, stretches: true, st: 'modify_speed_2', blurb: 'Varispeed by semitones. Changes length with pitch.',
    params: [P('transpos', 'semitones', -36, 36, -12, { brk: true, pitchy: true })] });
  add('modify accel', { program: 'modify speed', mode: 5, label: 'Accelerate', group: 'Pitch & time', ports: 1, stretches: true, st: 'modify_speed_5', blurb: 'Speeds up (or slows down) until the goal time.',
    params: [P('accel', 'ratio', 0.05, 16, 2), P('goaltime', 'pos', 0.25, 64, 4), P('starttime', 'pos', 0, 64, 0, { flag: '-s' })] });
  add('modify vibrato', { program: 'modify speed', mode: 6, label: 'Tape Vibrato', group: 'Pitch & time', ports: 1, blurb: 'Speed-wobble vibrato.',
    params: [P('vibrate', 'hz', 0.1, 30, 5, { brk: true }), P('vibdepth', 'semitones', 0, 12, 0.5, { brk: true })] });
  add('modify radical', { mode: 1, label: 'Reverse', group: 'Pitch & time', ports: 1, st: 'modify_radical_1', blurb: 'Plays the sound backwards.', params: [] });
  add('modify shred', { program: 'modify radical', mode: 2, label: 'Shred', group: 'Radical', ports: 1, blurb: 'Cuts into chunks and permutes them within the same length.',
    params: [P('repeats', 'int', 1, 20, 2), P('chunklen', 'secs', 0.02, 2, 0.25), P('scatter', 'ratio', 0, 8, 1, { flag: '-s' }), P('smooth', 'bool', 0, 1, 1, { flag: '-n' })] });
  add('modify scrub', { program: 'modify radical', mode: 3, label: 'Scrub', group: 'Radical', ports: 1, stretches: true, st: 'modify_radical_3', blurb: 'Hand-winds back and forth over a tape head.',
    params: [P('dur', 'pos', 1, 64, 8), P('down', 'semitones', -36, 0, -12, { flag: '-l' }), P('up', 'semitones', 0, 36, 12, { flag: '-h' }), P('forwards', 'bool', 0, 1, 0, { flag: '-f' })] });
  add('modify lofi', { program: 'modify radical', mode: 4, label: 'Bit Crush', group: 'Radical', ports: 1, st: 'modify_radical_4', blurb: 'Lower bit depth and sample-rate division.',
    params: [P('bit_resolution', 'int', 1, 16, 8), P('srate_division', 'int', 1, 256, 4)] });
  add('modify ringmod', { program: 'modify radical', mode: 5, label: 'Ring Mod', group: 'Radical', ports: 1, st: 'modify_radical_5', blurb: 'Ring modulation against a frequency. Sequence it with notes.',
    params: [P('modulating_frq', 'hz', 1, 5000, 60, { brk: true, pitchy: true })] });
  add('modify crossmod', { program: 'modify radical', mode: 6, label: 'Cross Mod', group: 'Combine', ports: 2, st: 'modify_radical_6', blurb: 'Multiplies A and B together: dense sidebands.', params: [] });
  add('modify delay', { program: 'modify revecho', mode: 1, label: 'Delay', group: 'Delay & space', ports: 1, stretches: true, blurb: 'Delay with feedback. Short delays + feedback resonate.',
    params: [P('delay', 'ms', 1, 5000, 250), P('mix', 'ratio', 0, 1, 0.5), P('feedback', 'ratio', -0.99, 0.99, 0.5), P('tail', 'secs', 0, 30, 2), P('prescale', 'gain', 0.01, 1, 1, { flag: '-p' }), P('invert', 'bool', 0, 1, 0, { flag: '-i' })] });
  add('modify lfodelay', { program: 'modify revecho', mode: 2, label: 'Modulated Delay', group: 'Delay & space', ports: 1, stretches: true, st: 'modify_revecho_2', blurb: 'Delay whose time is swept by an LFO (negative freq = random).',
    params: [P('delay', 'ms', 1, 5000, 250), P('mix', 'ratio', 0, 1, 0.5), P('feedback', 'ratio', -0.99, 0.99, 0.5), P('lfomod', 'ratio', 0, 1, 0.1), P('lfofreq', 'hz', -20, 20, 1),
      P('lfophase', 'ratio', 0, 1, 0), P('lfodelay', 'secs', 0, 30, 0), P('tail', 'secs', 0, 30, 2), P('prescale', 'gain', 0.01, 1, 1, { flag: '-p' }), P('seed', 'int', 0, 9999, 1, { flag: '-s' })] });
  add('modify stadium', { program: 'modify revecho', mode: 3, label: 'Stadium Echo', group: 'Delay & space', ports: 1, stretches: true, blurb: 'Stadium P.A. style echoes.',
    params: [P('gain', 'gain', 0.01, 1, 0.645654, { flag: '-g' }), P('roll_off', 'ratio', 0.01, 1, 1, { flag: '-r' }), P('size', 'ratio', 0.05, 10, 1, { flag: '-s' }), P('count', 'int', 2, 1000, 100, { flag: '-e' }), P('normalise', 'bool', 0, 1, 1, { flag: '-n' })] });
  add('modify stack', { label: 'Stack', group: 'Pitch & time', ports: 1, st: 'modify_stack', blurb: 'Stacks transposed copies of the sound.',
    params: [P('transpos', 'semitones', -24, 24, 7), P('count', 'int', 2, 16, 4), P('lean', 'ratio', 0.01, 1, 0.8), P('atk_offset', 'secs', 0, 1, 0), P('gain', 'gain', 0.1, 10, 1), P('dur', 'ratio', 0.01, 1, 1), P('normalise', 'bool', 0, 1, 1, { flag: '-n' })] });
  add('modify loudness', { mode: 1, label: 'Gain', group: 'Utility', ports: 1, blurb: 'Gain, can vary over time.', params: [P('gain', 'gain', 0, 4, 1, { brk: true })] });

  /* ---------------- Filter ---------------- */
  add('filter lohi', { mode: 1, label: 'Low/High Pass', group: 'Filter', ports: 1, st: 'filter_lohi_1', blurb: 'Stop-band above pass-band = low pass; below = high pass.',
    params: [P('attenuation', 'db', -96, 0, -60), P('pass_band', 'hz', 20, 20000, 2000, { pitchy: true }), P('stop_band', 'hz', 20, 20000, 3000, { pitchy: true }), P('tail', 'secs', 0, 10, 0, { flag: '-t' })] });
  add('filter bank', { label: 'Filter Bank', group: 'Filter', ports: 1, st: 'filter_bank_1', blurb: 'A bank of resonant filters on a harmonic or interval series. Q can move over time.',
    modes: [[1, 'harmonic series over low'], [2, 'odd harmonics over low'], [3, 'subharmonics under high'], [4, 'harmonics + linear offset'], [5, 'N equal intervals'], [6, 'equal intervals of N semitones']], mode: 1,
    params: [P('Q', 'ratio', 0.1, 2000, 400, { brk: true }), P('gain', 'gain', 0.01, 100, 1.5), P('lof', 'hz', 20, 15000, 110, { pitchy: true }), P('hif', 'hz', 40, 16000, 8000, { pitchy: true }),
      P('param', 'ratio', 0.1, 200, 7, { modes: [4, 5, 6], label: { 4: 'offset Hz', 5: 'filters', 6: 'interval st' } }), P('tail', 'secs', 0, 10, 0, { flag: '-t' }), P('scat', 'ratio', 0, 1, 0, { flag: '-s' }), P('double', 'bool', 0, 1, 0, { flag: '-d' })] });

  /* ---------------- Extend ---------------- */
  add('extend zigzag', { mode: 1, label: 'Zigzag', group: 'Extend', ports: 1, stretches: true, st: 'extend_zigzag_1', blurb: 'Reads back and forth at random inside a window.',
    params: [P('start', 'pos', 0, 64, 0), P('end', 'pos', 0.25, 64, 4), P('dur', 'pos', 1, 128, 16), P('minzig', 'secs', 0.02, 4, 0.1),
      P('splicelen', 'ms', 1, 200, 25, { flag: '-s' }), P('maxzig', 'secs', 0.05, 8, 0.6, { flag: '-m' }), P('seed', 'int', 0, 9999, 1, { flag: '-r' })] });
  add('extend loop', { mode: 2, label: 'Loop', group: 'Extend', ports: 1, stretches: true, st: 'extend_loop_1', blurb: 'Loops a segment, stepping forward through the file.',
    params: [P('dur', 'pos', 1, 128, 16), P('start', 'pos', 0, 64, 0), P('len', 'ms', 10, 5000, 250), P('step', 'ms', 0, 5000, 125, { flag: '-l' }),
      P('splen', 'ms', 1, 200, 25, { flag: '-w' }), P('scat', 'ms', 0, 1000, 0, { flag: '-s' }), P('frombeginning', 'bool', 0, 1, 0, { flag: '-b' })] });
  add('extend scramble', { mode: 1, label: 'Scramble', group: 'Extend', ports: 1, stretches: true, st: 'extend_scramble_1', blurb: 'Cuts random chunks and splices them end to end.',
    params: [P('minseglen', 'secs', 0.02, 4, 0.1), P('maxseglen', 'secs', 0.04, 8, 0.4), P('outdur', 'pos', 1, 128, 16),
      P('splen', 'ms', 1, 200, 25, { flag: '-w' }), P('seed', 'int', 0, 9999, 1, { flag: '-s' }), P('keepstart', 'bool', 0, 1, 0, { flag: '-b' }), P('keepend', 'bool', 0, 1, 0, { flag: '-e' })] });
  add('extend drunk', { mode: 1, label: 'Drunk Walk', group: 'Extend', ports: 1, stretches: true, st: 'extend_drunk_1', blurb: 'Splices segments chosen by a drunken walk through the file.',
    params: [P('outdur', 'pos', 1, 128, 16), P('locus', 'pos', 0, 64, 2, { brk: true }), P('ambitus', 'secs', 0.01, 10, 0.5, { brk: true }), P('step', 'secs', 0.003, 4, 0.1, { brk: true }),
      P('clock', 'secs', 0.04, 2, 0.125, { brk: true }), P('splicelen', 'ms', 1, 100, 15, { flag: '-s' }), P('clokrand', 'ratio', 0, 1, 0, { flag: '-c', brk: true }),
      P('overlap', 'ratio', 0, 0.99, 0, { flag: '-o', brk: true }), P('seed', 'int', 0, 9999, 1, { flag: '-r' })] });
  add('extend baktobak', { label: 'Back to Back', group: 'Extend', ports: 1, stretches: true, st: 'extend_baktobak', blurb: 'A reversed copy joined to a normal copy.',
    params: [P('join_time', 'pos', 0.25, 64, 2), P('splice_length', 'ms', 1, 200, 15)] });
  add('extend doublets', { label: 'Doublets', group: 'Extend', ports: 1, stretches: true, st: 'extend_doublets', blurb: 'Cuts into segments and repeats each one.',
    params: [P('segdur', 'secs', 0.01, 4, 0.125, { brk: true }), P('repets', 'int', 2, 32, 2), P('sync', 'bool', 0, 1, 0, { flag: '-s' })] });

  /* ---------------- Envelope ---------------- */
  add('envel replace', { mode: 1, label: 'Replace Envelope', group: 'Combine', ports: 2, st: 'envel_replace_1', blurb: 'Gives A the loudness contour of B.',
    params: [P('wsize', 'ms', 5, 1000, 20)] });
  add('envspeak', { program: 'envspeak envspeak', label: 'Syllables', group: 'Envelope', ports: 1, stretches: true, st: 'envspeak_envspeak_1', blurb: 'Finds “syllables” by their envelope and rearranges them.',
    modes: [[1, 'repeat each'], [2, 'reverse-repeat each'], [5, 'repeat, shrinking from end'], [6, 'repeat, shrinking from start'], [8, 'repeat, lopping off the end'], [9, 'repeat, lopping off the start'], [11, 'random reorder']], mode: 1,
    params: [P('wsize', 'ms', 5, 500, 50), P('splice', 'ms', 1, 100, 15), P('offset', 'int', 0, 32, 0, { modes: [1, 2, 5, 6, 8, 9] }), P('repet', 'int', 2, 16, 2, { brk: true, modes: [1, 5, 6, 8, 9] }),
      P('rand', 'ratio', 0, 1, 0, { modes: [1, 5, 6, 8, 9] }), P('ratio', 'ratio', 0.01, 1, 0.7, { modes: [8, 9] }), P('seed', 'int', 0, 9999, 0, { modes: [11] })] });

  /* ---------------- Spectral (pvoc anal -> program -> pvoc synth) ---------------- */
  add('blur blur', { label: 'Spectral Blur', group: 'Spectral', domain: 'spectral', ports: 1, st: 'blur_blur', blurb: 'Time-averages the spectrum over N windows.',
    params: [P('blurring', 'windows', 1, 400, 24, { brk: true })] });
  add('stretch time', { mode: 1, label: 'Spectral Stretch', group: 'Spectral', domain: 'spectral', ports: 1, stretches: true, blurb: 'Time-stretch without changing pitch.',
    params: [P('timestretch', 'ratio', 0.1, 16, 2, { brk: true })] });
  add('morph morph', { label: 'Morph', group: 'Combine', domain: 'spectral', ports: 2, st: 'morph_morph_1', blurb: 'Morphs spectrum A into B.',
    modes: [[1, 'linear / curved'], [2, 'cosine spline']], mode: 2,
    params: [P('as', 'pos', 0, 64, 0), P('ae', 'pos', 0, 64, 4), P('fs', 'pos', 0, 64, 0), P('fe', 'pos', 0, 64, 4), P('expa', 'exp', 0.1, 8, 1), P('expf', 'exp', 0.1, 8, 1), P('stagger', 'pos', 0, 16, 0, { flag: '-s' })] });


  /* ================= PHASE 2: the spectral toolbox (all wrapped in pvoc anal -> ... -> pvoc synth) ================= */
  const SP = (key, spec) => add(key, { domain: 'spectral', group: 'Spectral', ports: 1, ...spec });
  const fmt = (def = 12) => P('formant_bands', 'int', 2, 48, def, { prefix: '-p', label: { all: 'formant bands/oct' } });   // CDP's compulsory -pN (pitchwise formant envelope)
  const quick = P('quick', 'bool', 0, 1, 0, { flag: '-i', inline: true });
  // blur
  SP('blur avrg', { label: 'Spectral Average', st: 'blur_avrg', blurb: 'Averages energy across N adjacent channels (N is odd).', params: [P('N', 'int', 1, 255, 9, { brk: true, odd: true })] });
  SP('blur chorus', { label: 'Spectral Chorus', st: 'blur_chorus_5', blurb: 'Randomises partial amplitudes and/or frequencies.',
    modes: [[1, 'amplitudes'], [2, 'frequencies'], [3, 'frequencies up only'], [4, 'frequencies down only'], [5, 'amps + freqs'], [6, 'amps + freqs up'], [7, 'amps + freqs down']], mode: 5,
    params: [P('aspread', 'ratio', 1, 1028, 4, { brk: true, modes: [1, 5, 6, 7] }), P('fspread', 'ratio', 1, 4, 1.5, { brk: true, modes: [2, 3, 4, 5, 6, 7] })] });
  SP('blur scatter', { label: 'Thin Randomly', st: 'blur_scatter', blurb: 'Keeps only N random blocks of each spectral window.',
    params: [P('keep', 'int', 1, 512, 48, { brk: true }), P('blocksize', 'hz', 0, 4000, 0, { flag: '-b', brk: true, omit: 0 }), P('randomise', 'bool', 0, 1, 0, { flag: '-r' }), P('no_normalise', 'bool', 0, 1, 0, { flag: '-n' })] });
  SP('blur noise', { label: 'Spectral Noise', st: 'blur_noise', blurb: 'Fills the spectrum with noise (0 none, 1 saturated).', params: [P('noise', 'ratio', 0, 1, 0.3, { brk: true })] });
  SP('blur suppress', { label: 'Suppress Loudest', st: 'blur_suppress', blurb: 'Removes the N loudest partials in every window.', params: [P('N', 'int', 1, 128, 4, { brk: true })] });
  SP('blur drunk', { label: 'Spectral Drunk', st: 'blur_drunk', stretches: true, blurb: 'Drunken walk along the analysis windows.',
    params: [P('range', 'int', 1, 200, 6), P('starttime', 'pos', 0, 64, 0), P('duration', 'pos', 1, 128, 16), P('no_repeats', 'bool', 0, 1, 0, { flag: '-z' })] });
  SP('blur spread', { label: 'Spread Peaks', st: 'blur_spread', blurb: 'Spreads spectral peaks: controlled noisiness.', params: [fmt(), quick, P('spread', 'ratio', 0, 1, 1, { flag: '-s', brk: true })] });
  // focus
  SP('focus accu', { label: 'Accumulate', st: 'focus_accu', stretches: false, blurb: 'Each band sustains until something louder arrives: a spectral “hold”.',
    params: [P('decay', 'ratio', 0.001, 1, 0.5, { flag: '-d' }), P('glis', 'ratio', -11.7, 11.7, 0, { flag: '-g' })] });
  SP('focus exag', { label: 'Exaggerate', st: 'focus_exag', blurb: '> 0 widens troughs, < 0 widens peaks.', params: [P('exaggeration', 'ratio', -20, 20, 3, { brk: true })] });
  SP('focus focus', { label: 'Focus', st: 'focus_focus', blurb: 'Focuses energy onto the strongest spectral peaks.',
    params: [fmt(), quick, P('pk', 'int', 1, 16, 4), P('bw', 'ratio', 0.01, 4, 0.25, { brk: true }), P('bt', 'hz', 20, 10000, 50, { flag: '-b', brk: true }), P('tp', 'hz', 100, 20000, 10000, { flag: '-t', brk: true }), P('stable', 'int', 0, 4097, 0, { flag: '-s', omit: 0 })] });
  SP('focus fold', { label: 'Fold', st: 'focus_fold', blurb: 'Octave-folds every component into a frequency range.', params: [P('lofrq', 'hz', 20, 10000, 200, { brk: true, pitchy: true }), P('hifrq', 'hz', 40, 20000, 800, { brk: true, pitchy: true }), P('fuller', 'bool', 0, 1, 0, { flag: '-x' })] });
  SP('focus step', { label: 'Stepped Freeze', st: 'focus_step', blurb: 'Freezes the spectrum at regular steps. Steps are in beats, so it locks to tempo.', params: [P('timestep', 'pos', 0.0625, 16, 0.5)] });
  SP('spec magnify', { label: 'Freeze Window', st: 'spec_magnify', stretches: true, blurb: 'Holds one analysis window for a whole duration.', params: [P('time', 'pos', 0, 64, 1), P('dur', 'pos', 0.25, 128, 8)] });
  SP('spec gain', { label: 'Spectral Gain', st: 'spec_gain', blurb: 'Gain applied in the spectral domain.', params: [P('gain', 'gain', 0, 10, 1, { brk: true })] });
  // strange
  SP('strange shift', { label: 'Frequency Shift', st: 'strange_shift_4', blurb: 'Linear frequency shift of all or part of the spectrum.',
    modes: [[1, 'whole spectrum'], [2, 'above the divide'], [3, 'below the divide'], [4, 'inside a range'], [5, 'outside a range']], mode: 1,
    params: [P('frqshift', 'hz', -2000, 2000, 100, { brk: true }), P('frq_divide', 'hz', 20, 20000, 500, { brk: true, modes: [2, 3] }), P('frqlo', 'hz', 20, 20000, 200, { brk: true, modes: [4, 5] }),
      P('frqhi', 'hz', 20, 20000, 2000, { brk: true, modes: [4, 5] }), P('log', 'bool', 0, 1, 0, { flag: '-l' })] });
  SP('strange glis', { label: 'Glissando', st: 'strange_glis_1', blurb: 'Glissandi inside the sound’s changing spectral envelope.',
    modes: [[1, 'Shepard tones'], [2, 'inharmonic glide'], [3, 'self-glissando']], mode: 1,
    params: [fmt(), quick, P('glisrate', 'semitones', -48, 48, 6, { brk: true }), P('hzstep', 'hz', 10, 5000, 100, { modes: [2] }), P('topfrq', 'hz', 0, 20000, 0, { flag: '-t', omit: 0 })] });
  SP('strange waver', { label: 'Waver', st: 'strange_waver_1', blurb: 'Oscillates between harmonic and inharmonic states.',
    modes: [[1, 'standard stretch'], [2, 'set the stretch type']], mode: 1,
    params: [P('vibfrq', 'hz', 0.01, 30, 2, { brk: true }), P('stretch', 'ratio', 1, 4, 1.5, { brk: true }), P('botfrq', 'hz', 20, 10000, 200), P('expon', 'exp', 0.1, 4, 1, { modes: [2] })] });
  SP('strange invert', { label: 'Spectral Invert', st: 'strange_invert_1', blurb: 'Turns the spectrum upside down.', modes: [[1, 'normal'], [2, 'keep the amplitude envelope']], mode: 1, params: [] });
  SP('stretch spectrum', { label: 'Stretch Spectrum', st: 'stretch_spectrum_1', blurb: 'Stretches partial frequencies above or below a divide: bells and gongs.',
    modes: [[1, 'above the divide'], [2, 'below the divide']], mode: 1,
    params: [P('frq_divide', 'hz', 20, 10000, 400), P('maxstretch', 'ratio', 0.1, 4, 1.5), P('exponent', 'exp', 0.1, 4, 1), P('depth', 'ratio', 0, 1, 1, { flag: '-d', brk: true })] });
  // pitch
  SP('repitch transpose', { mode: 3, label: 'Spectral Transpose', group: 'Pitch', st: 'repitch_transpose_3', blurb: 'Transposes the spectrum, formants and all. Sequence it with notes.',
    params: [P('transpos', 'semitones', -48, 48, 7, { brk: true, pitchy: true }), P('minfrq', 'hz', 0, 10000, 0, { flag: '-l', omit: 0 }), P('maxfrq', 'hz', 0, 20000, 0, { flag: '-h', omit: 0 }), P('fuller', 'bool', 0, 1, 0, { flag: '-x' })] });
  SP('repitch transposef', { mode: 3, label: 'Transpose, Keep Formants', group: 'Pitch', st: 'repitch_transposef_3', blurb: 'Transposes pitch while the formants stay put: no chipmunks.',
    params: [fmt(), quick, P('transpos', 'semitones', -48, 48, 7, { brk: true, pitchy: true }), P('minf', 'hz', 0, 10000, 0, { flag: '-l', omit: 0, brk: true }), P('maxf', 'hz', 0, 20000, 0, { flag: '-h', omit: 0, brk: true }), P('fuller', 'bool', 0, 1, 0, { flag: '-x' })] });
  SP('pitch tune', { mode: 2, label: 'Tune', group: 'Pitch', st: 'pitch_tune_1', blurb: 'Pulls partials onto the harmonics of chosen pitches: type notes, or follow a Spindle synth.',
    params: [P('pitch_template', 'pitchlist', 0, 127, '48 55 60 64 67'), P('focus', 'ratio', 0, 1, 1, { flag: '-f', brk: true }), P('clarity', 'ratio', 0, 1, 0.5, { flag: '-c', brk: true }),
      P('trace', 'int', 0, 512, 0, { flag: '-t', omit: 0, brk: true }), P('bcut', 'hz', 0, 2000, 0, { flag: '-b', omit: 0, brk: true })] });
  // hilite
  SP('hilite trace', { label: 'Trace', group: 'Highlight', st: 'hilite_trace_1', blurb: 'Keeps only the N loudest partials in each window.',
    modes: [[1, 'whole spectrum'], [2, 'above low freq'], [3, 'below high freq'], [4, 'between low and high']], mode: 1,
    params: [P('N', 'int', 1, 512, 8, { brk: true }), P('lofrq', 'hz', 20, 20000, 200, { brk: true, modes: [2, 4] }), P('hifrq', 'hz', 20, 20000, 4000, { brk: true, modes: [3, 4] }), P('retain_outside', 'bool', 0, 1, 0, { flag: '-r', modes: [2, 3, 4] })] });
  SP('hilite arpeg', { label: 'Arpeggiate Spectrum', group: 'Highlight', blurb: 'A sweeping band plays through the spectrum like an arpeggio.',
    modes: [[1, 'band only'], [2, 'boost band'], [3, 'below, then boost'], [4, 'above, then boost'], [5, 'band and below'], [6, 'band and above'], [7, 'once below, then normal'], [8, 'once above, then normal']], mode: 1,
    params: [P('wave', 'enum', 1, 4, 2, { options: [[1, 'downramp'], [2, 'sine'], [3, 'saw'], [4, 'upramp']] }), P('rate', 'hz', 0.05, 50, 2, { brk: true }), P('startphase', 'ratio', 0, 1, 0, { flag: '-p', minByMode: { 4: 0.51, 8: 0.51 } }),
      P('lofrq', 'hz', 0, 20000, 0, { flag: '-l', brk: true, omit: 0 }), P('hifrq', 'hz', 0, 20000, 0, { flag: '-h', brk: true, omit: 0 }), P('bandwidth', 'hz', 0, 4000, 0, { flag: '-b', brk: true, omit: 0, modes: [1, 2, 3, 4, 7, 8] }),
      P('amp', 'gain', 0.1, 100, 10, { flag: '-a', brk: true }), P('decay', 'exp', 0.1, 8, 1, { flag: '-N', brk: true, modes: [1, 2, 3, 4] }), P('sustain', 'int', 1, 100, 3, { flag: '-s', brk: true, modes: [1, 2, 3, 4] }),
      P('track', 'bool', 0, 1, 0, { flag: '-T', modes: [1, 2, 3, 4] }), P('let_ring', 'bool', 0, 1, 0, { flag: '-K', modes: [1, 2, 3, 4] })] });
  SP('hilite pluck', { label: 'Pluck', group: 'Highlight', blurb: 'Accents newly prominent partials. Try it after Arpeggiate Spectrum.', params: [P('gain', 'gain', 0, 100, 4, { brk: true })] });
  // combine (two inputs)
  const CB = (key, spec) => SP(key, { group: 'Combine', ports: 2, ...spec });
  CB('combine cross', { label: 'Spectral Cross', st: 'combine_cross', blurb: 'A’s frequencies with B’s amplitudes.', params: [P('interp', 'ratio', 0, 1, 1, { flag: '-i', brk: true })] });
  CB('combine diff', { label: 'Spectral Difference', st: 'combine_diff', blurb: 'Subtracts B’s spectrum from A’s.', params: [P('crossover', 'ratio', 0, 1, 1, { flag: '-c', brk: true }), P('keep_negative', 'bool', 0, 1, 0, { flag: '-a' })] });
  CB('combine max', { label: 'Spectral Max', st: 'combine_max', blurb: 'The louder of A or B in every channel and window.', params: [] });
  CB('combine mean', { label: 'Spectral Mean', st: 'combine_mean_1', blurb: 'A spectral average of A and B.',
    modes: [[1, 'mean amps · mean pitch'], [2, 'mean amps · mean freq'], [3, 'A’s amps · mean pitch'], [4, 'A’s amps · mean freq'], [5, 'B’s amps · mean pitch'], [6, 'B’s amps · mean freq'], [7, 'max amps · mean pitch'], [8, 'max amps · mean freq']], mode: 1,
    params: [P('lofrq', 'hz', 0, 20000, 0, { flag: '-l', omit: 0 }), P('hifrq', 'hz', 0, 20000, 0, { flag: '-h', omit: 0 }), P('chans', 'int', 0, 512, 0, { flag: '-c', omit: 0 }), P('zero_outside', 'bool', 0, 1, 0, { flag: '-z' })] });
  CB('combine sum', { label: 'Spectral Sum', st: 'combine_sum', blurb: 'Adds B’s spectrum to A’s.', params: [P('crossover', 'ratio', 0, 1, 1, { flag: '-c', brk: true })] });
  CB('combine interleave', { label: 'Spectral Interleave', st: 'combine_interleave', blurb: 'Alternates windows: leafsize windows of A, then of B.', params: [P('leafsize', 'int', 1, 200, 4)] });
  CB('morph bridge', { label: 'Morph Bridge', st: 'morph_bridge_1', blurb: 'A bridging interpolation between A and B, with level options.',
    modes: [[1, 'level from the interpolation'], [2, 'follows the quieter'], [3, 'follows A'], [4, 'follows B'], [5, 'moves A → B'], [6, 'moves B → A']], mode: 1,
    params: [P('offset', 'pos', 0, 64, 0, { flag: '-a' }), P('sf2', 'ratio', 0, 1, 0, { flag: '-b' }), P('sa2', 'ratio', 0, 1, 0, { flag: '-c' }), P('ef2', 'ratio', 0, 1, 1, { flag: '-d' }),
      P('ea2', 'ratio', 0, 1, 1, { flag: '-e' }), P('start', 'pos', 0, 64, 0, { flag: '-f' }), P('end', 'pos', 0, 128, 0, { flag: '-g', omit: 0 })] });
  CB('formants vocode', { label: 'Formant Vocode', st: 'formants_vocode', blurb: 'Imposes B’s spectral envelope on A: a vocoder.',
    params: [fmt(), P('lof', 'hz', 0, 10000, 0, { flag: '-l', omit: 0 }), P('hif', 'hz', 0, 20000, 0, { flag: '-h', omit: 0 }), P('gain', 'gain', 0.01, 2, 1, { flag: '-g' })] });
  CB('specross partials', { label: 'Partial Cross', blurb: 'Interpolates B’s partials toward A’s (both should be pitched).',
    params: [P('tuning', 'semitones', 0.1, 12, 1), P('minwin', 'int', 1, 50, 2), P('signois', 'db', 1, 120, 80), P('harmcnt', 'int', 1, 8, 5), P('lo', 'hz', 10, 2000, 10), P('hi', 'hz', 100, 3000, 2756),
      P('thresh', 'ratio', 0, 1, 0.002), P('level', 'gain', 0.01, 4, 1), P('interp', 'ratio', 0, 1, 0.5, { brk: true }), P('keep_envelope', 'bool', 0, 1, 0, { flag: '-a' }), P('extend_pitch', 'bool', 0, 1, 0, { flag: '-p' })] });
  // formant shaping (specfnu)
  const FN = (key, mode, spec) => SP(key, { program: 'specfnu specfnu', mode, group: 'Formants', ...spec });
  const g = P('gain', 'gain', 0.01, 10, 1, { flag: '-g' }), sw = P('short_window', 'bool', 0, 1, 0, { flag: '-s' }), ex = P('no_inharmonic', 'bool', 0, 1, 0, { flag: '-x' }), rp = P('silence_unpitched', 'bool', 0, 1, 0, { flag: '-r' }), arp = P('arprate', 'hz', -50, 50, 0, { flag: '-p', omit: 0 });
  FN('specfnu narrow', 1, { label: 'Narrow Formants', st: 'specfnu_specfnu_1', blurb: 'Steepens the skirts of formant peaks.', params: [P('narrow', 'ratio', 1, 1000, 4, { brk: true }), g, P('zero_top', 'bool', 0, 1, 0, { flag: '-t' }), P('force_fundamental', 'bool', 0, 1, 0, { flag: '-f' }), sw, ex, rp] });
  FN('specfnu squeeze', 2, { label: 'Squeeze Formants', st: 'specfnu_specfnu_2', blurb: 'Squeezes the spectrum around one formant.', params: [P('squeeze', 'ratio', 1, 10, 2, { brk: true }), P('centre', 'int', 1, 4, 1), g, P('around_trough', 'bool', 0, 1, 0, { flag: '-t' }), sw, ex, rp] });
  FN('specfnu invert', 3, { label: 'Invert Formants', st: 'specfnu_specfnu_3', blurb: 'Formant peaks become troughs. Vibrate > 0 cycles between the two.', params: [P('vibrate', 'hz', 0, 20, 0, { brk: true }), g, sw, ex, rp] });
  FN('specfnu rotate', 4, { label: 'Rotate Formants', st: 'specfnu_specfnu_4', blurb: 'Formants travel up (or down) and wrap around.', params: [P('rspeed', 'ratio', -300, 300, 1, { brk: true }), g, sw, ex, rp] });
  FN('specfnu negative', 5, { label: 'Spectral Negative', st: 'specfnu_specfnu_5', blurb: 'Inverts every channel’s spectral value.', params: [g, P('flat', 'bool', 0, 1, 0, { flag: '-f' })] });
  FN('specfnu octave', 11, { label: 'Octave Under Formants', blurb: 'Octave-shifts the pitch while the formants stay.', params: [P('octshift', 'ratio', -4, 4, -1, { brk: true }), g, arp, sw, ex, rp, P('fill_top', 'bool', 0, 1, 0, { flag: '-f' })] });
  FN('specfnu transpose', 12, { label: 'Transpose Under Formants', st: 'specfnu_specfnu_8', blurb: 'Semitone transposition under fixed formants, with optional arpeggiation.', params: [P('transpos', 'semitones', -48, 48, 7, { brk: true, pitchy: true }), g, arp, sw, ex, rp, P('fill_top', 'bool', 0, 1, 0, { flag: '-f' })] });
  FN('specfnu frqshift', 13, { label: 'Freq Shift Under Formants', blurb: 'Frequency-shifts partials under fixed formants.', params: [P('frqshift', 'hz', -1000, 1000, 100, { brk: true }), g, arp, sw, ex, rp] });
  FN('specfnu respace', 14, { label: 'Respace Partials', blurb: 'Gives the partials a new spacing in Hz, keeping the formants.', params: [P('respace', 'hz', 1, 1000, 150, { brk: true }), g, arp, sw, ex, rp] });
  FN('specfnu pinvert', 15, { label: 'Pitch Invert', blurb: 'Inverts the melody around a pitch (0 = the mean pitch), keeping formants.', params: [P('map', 'literal', 0, 0, '0'), P('about', 'midi', 0, 127, 0, { brk: true, pitchy: true }), g, arp, sw, ex, rp] });
  FN('specfnu pexagg', 16, { label: 'Pitch Exaggerate', blurb: 'Widens (or smooths) the pitch line around a pitch, keeping formants.', params: [P('about', 'midi', 0, 127, 0, { brk: true, pitchy: true }), P('rang', 'ratio', 0, 1, 0.5), g, arp, P('above_only', 'bool', 0, 1, 0, { flag: '-A' }), P('below_only', 'bool', 0, 1, 0, { flag: '-B' }), sw, ex, rp] });
  FN('specfnu quantise', 17, { label: 'Pitch Quantise', st: 'specfnu_specfnu_17', blurb: 'Forces the pitch onto a set of notes (or a Spindle synth’s notes, over time), keeping formants.', params: [P('datafile', 'pfield', 0, 127, '60 62 64 67 69'), g, arp, sw, ex, rp, P('ornaments', 'bool', 0, 1, 0, { flag: '-o' }), P('no_smoothing', 'bool', 0, 1, 0, { flag: '-n' })] });
  FN('specfnu prand', 18, { label: 'Pitch Randomise', blurb: 'Randomises the pitch within a range, optionally onto a set of notes first.', params: [P('datafile', 'pfield', 0, 127, '', { optional: true }), P('range', 'semitones', 0, 96, 3), P('slew', 'ratio', 0.1, 10, 1), g, arp, sw, ex, rp, P('fast', 'bool', 0, 1, 0, { flag: '-o' }), P('no_smoothing', 'bool', 0, 1, 0, { flag: '-n' }), P('no_reshape', 'bool', 0, 1, 0, { flag: '-k' })] });
  FN('specfnu randomise', 19, { label: 'Randomise Partials', st: 'specfnu_specfnu_19', blurb: 'Randomly shifts partial frequencies under the formants.', params: [P('rand', 'ratio', 0, 1, 0.3, { brk: true }), g, arp, sw, ex, rp] });
  FN('specfnu sinespeech', 23, { label: 'Sine Speech', blurb: 'Replaces each formant with a single sine wave: speech as whistles.', params: [P('hffile', 'pfield', 0, 127, '', { optional: true }), P('sining', 'ratio', 0, 1, 1), P('smooth', 'bool', 0, 1, 0, { flag: '-S' }), sw, rp] });


  /* ================= PHASE 3: Spindle's own bank (things SoundThread doesn't have) ================= */
  const lit = (name, tok) => P(name, 'literal', 0, 0, tok);
  // ---- PSOW: pitch-synchronous grains (FOFs). Each node first tracks pitch with repitch getpitch. ----
  const PITCH = ['pvoc anal 1 {wav} psow_in.ana', 'repitch getpitch 2 psow_in.ana psow_tone.ana pitch.brk {preflags}'];
  const PITCH2 = ['pvoc anal 1 {wav2} psow_in2.ana', 'repitch getpitch 2 psow_in2.ana psow_tone2.ana pitch2.brk {preflags}'];
  const track = [P('pitch_lo', 'hz', 20, 1000, 60, { flag: '-l', pre: true, label: { all: 'track from (Hz)' } }), P('pitch_hi', 'hz', 100, 4000, 1200, { flag: '-h', pre: true, label: { all: 'track to (Hz)' } })];
  const PS = (key, spec) => add(key, { group: 'PSOW · voice grains', ports: 1, pre: PITCH, ...spec, params: [lit('pitchdata', 'pitch.brk'), ...spec.params, ...track] });
  PS('psow stretch', { label: 'Grain Stretch (PSOW)', stretches: true, blurb: 'Stretches a voice by spacing out its glottal pulses; the pulses themselves stay intact.',
    params: [P('timestretch', 'ratio', 0.1, 16, 2), P('segcnt', 'int', 1, 32, 2)] });
  PS('psow dupl', { label: 'Pulse Duplicate (PSOW)', stretches: true, blurb: 'Repeats each chunk of glottal pulses.', params: [P('repeat_cnt', 'int', 1, 16, 2), P('segcnt', 'int', 1, 32, 1)] });
  PS('psow delete', { label: 'Pulse Delete (PSOW)', stretches: true, blurb: 'Shrinks time by keeping 1 in N chunks of pulses.', params: [P('propkeep', 'int', 2, 32, 2), P('segcnt', 'int', 1, 32, 1)] });
  PS('psow strtrans', { label: 'Stretch + Transpose (PSOW)', stretches: true, blurb: 'Repositions and overlaps pulses: stretch and transpose interact.', params: [P('timestretch', 'ratio', 0.1, 16, 1.5), P('segcnt', 'int', 1, 32, 1), P('trans', 'semitones', -24, 24, 5)] });
  PS('psow features', { label: 'Voice Features (PSOW)', blurb: 'New vocal features on the same pulses: vibrato, hoarseness, subharmonics, formant shift.',
    modes: [[1, 'transpose with timewarp'], [2, 'transpose + lower pitch']], mode: 1,
    params: [P('segcnt', 'int', 1, 32, 1), P('trans', 'semitones', -24, 24, 0), P('vibfrq', 'hz', 0, 30, 5), P('vibdepth', 'semitones', 0, 6, 0.3), P('spectrans', 'semitones', -24, 24, 0),
      P('hoarseness', 'ratio', 0, 1, 0.2), P('attenuation', 'ratio', 0, 1, 1), P('subharmno', 'int', 0, 8, 0), P('subharmamp', 'ratio', 0, 1, 0.5), P('fof_stretch', 'ratio', 1, 512, 1), P('alt', 'bool', 0, 1, 0, { flag: '-a' })] });
  PS('psow sustain', { label: 'Pulse Sustain (PSOW)', stretches: true, blurb: 'Freezes one pulse and sustains it, with vibrato. Output must be longer than the input.',
    params: [P('time', 'pos', 0, 64, 1), P('dur', 'pos', 1, 256, 32), P('segcnt', 'int', 1, 32, 1), P('vibfrq', 'hz', 0, 30, 5), P('vibdepth', 'semitones', 0, 6, 0.3), P('transpos', 'semitones', -24, 24, 0, { brk: true, pitchy: true }), P('gain', 'gain', 0, 2, 1), P('smooth', 'bool', 0, 1, 1, { flag: '-s' })] });
  PS('psow space', { label: 'Pulse Space (PSOW)', blurb: 'Sends alternate pulses left and right, adding a subharmonic.', params: [P('subno', 'int', 2, 5, 2), P('separation', 'ratio', -1, 1, 0.8), P('balance', 'ratio', 0.1, 8, 1), P('hisuppress', 'ratio', 0, 1, 0)] });
  add('psow synth', { group: 'PSOW · voice grains', ports: 1, pre: PITCH, mode: 2, label: 'Pulse Synth (PSOW)', blurb: 'The voice’s pulses imposed on a synthesized chord. Type the chord, or follow a Spindle synth.',
    params: [P('oscdata', 'notefile', 0, 127, 'C3 G3 C4 E4', { format: 'oscdata' }), lit('pitchdata', 'pitch.brk'), P('depth', 'ratio', 0, 1, 0.8), ...track] });
  add('psow impose', { group: 'PSOW · voice grains', ports: 2, pre: PITCH, label: 'Pulse Impose (PSOW)', blurb: 'Imposes A’s vocal pulses onto sound B.',
    params: [lit('pitchdata', 'pitch.brk'), P('depth', 'ratio', 0, 1, 0.8), P('wsize', 'ms', 5, 100, 20), P('gate', 'db', -96, 0, -40), ...track] });
  add('psow interleave', { group: 'PSOW · voice grains', ports: 2, pre: [...PITCH, ...PITCH2], label: 'Pulse Interleave (PSOW)', blurb: 'Interleaves the pulses of two voices.',
    params: [lit('pbrk1', 'pitch.brk'), lit('pbrk2', 'pitch2.brk'), P('grplen', 'int', 1, 32, 2), P('bias', 'ratio', -1, 1, 0), P('bal', 'ratio', 0.1, 10, 1), P('weight', 'ratio', 0.1, 10, 1), ...track] });
  add('formants put', { group: 'Formants', domain: 'spectral', ports: 2, label: 'Formant Transfer', blurb: 'Extracts B’s formants (vowel shape) and puts them on A.',
    modes: [[1, 'replace A’s formants'], [2, 'add on top of A’s formants']], mode: 1, pre: ['formants get {in2} fmnt.for {preflags}'], io: ['{in}', 'fmnt.for', '{out}'],
    params: [P('formant_bands', 'int', 2, 48, 12, { prefix: '-p', pre: true, label: { all: 'formant bands/oct' } }), P('quick', 'bool', 0, 1, 0, { flag: '-i', modes: [1] }),
      P('lof', 'hz', 0, 10000, 0, { flag: '-l', omit: 0 }), P('hif', 'hz', 0, 20000, 0, { flag: '-h', omit: 0 }), P('gain', 'gain', 0.01, 2, 1, { flag: '-g' })] });

  // ---- Texture: swarms of the input sound, placed by note data (typed, or a Spindle synth's notes) ----
  const notes = (kind, def) => [P('notedata', 'texdata', 0, 127, def, { kind }), P('srcpitch', 'midi', 0, 127, 60, { virtual: true, label: { all: 'source pitch' } })];
  const one = [lit('sndfirst', '1'), lit('sndlast', '1')];
  const gains = [P('mingain', 'int', 1, 127, 64), P('maxgain', 'int', 1, 127, 100)];
  const durs = [P('mindur', 'pos', 0.0625, 16, 0.25), P('maxdur', 'pos', 0.0625, 32, 1)];
  const pitches = [P('minpitch', 'midi', 0, 127, 36), P('maxpitch', 'midi', 0, 127, 84)];
  const texFlags = (posDef = 0.5, posMin = 0) => [P('atten', 'ratio', 0.01, 1, 0.8, { flag: '-a' }), P('position', 'ratio', posMin, 1, posDef, { flag: '-p' }), P('spread', 'ratio', 0, 1, 1, { flag: '-s' }), P('seed', 'int', 0, 9999, 1, { flag: '-r' }), P('whole', 'bool', 0, 1, 0, { flag: '-w' })];
  const grp = (cmax = 6) => [P('phgrid', 'beatms', 0, 4, 0), P('gpspace', 'int', 0, 5, 1), P('gpsprange', 'ratio', 0, 1, 1), P('amprise', 'int', 0, 127, 0), P('contour', 'int', 0, cmax, 0)];
  const TX = (key, spec) => add(key, { group: 'Texture', ports: 1, stretches: true, ...spec });
  const tmodes = [[1, 'on a harmonic field (all octaves)'], [3, 'on a harmonic set (these pitches)'], [5, 'no pitch field']];
  TX('texture simple', { label: 'Texture', modes: tmodes, mode: 1, blurb: 'A cloud of copies of the sound, pitched onto your notes. Packing and durations are in beats.',
    params: [...notes('field', 'C3 Eb3 G3 Bb3'), P('outdur', 'pos', 1, 256, 16), P('packing', 'pos', 0.03125, 8, 0.25), P('scatter', 'ratio', 0, 10, 0.5), P('tgrid', 'beatms', 0, 4, 0), ...one, ...gains, ...durs, ...pitches, P('omit', 'int', 0, 64, 0), ...texFlags()] });
  TX('texture grouped', { label: 'Grouped Texture', modes: tmodes, mode: 1, blurb: 'Texture made of little groups (flurries) of events.',
    params: [...notes('field', 'C3 Eb3 G3 Bb3'), P('outdur', 'pos', 1, 256, 16), P('packing', 'pos', 0.03125, 8, 1), P('scatter', 'ratio', 0, 10, 0.5), P('tgrid', 'beatms', 0, 4, 0), ...one, ...gains, ...durs, ...pitches, ...grp(),
      P('gpsizelo', 'int', 1, 64, 2), P('gpsizehi', 'int', 1, 64, 6), P('gppaklo', 'ms', 5, 2000, 60), P('gppakhi', 'ms', 5, 4000, 200), P('gpranglo', 'int', 0, 48, 3), P('gpranghi', 'int', 0, 48, 12),
      ...texFlags(), P('fixed_step', 'bool', 0, 1, 0, { flag: '-d' }), P('vary_instr', 'bool', 0, 1, 0, { flag: '-i' })] });
  TX('texture timed', { label: 'Timed Texture', modes: [[1, 'on a harmonic field'], [5, 'no pitch field']], mode: 5, blurb: 'Uses your notes’ timing as the rhythm: follow a Spindle synth to play its groove with this sound.',
    params: [...notes('timed', 'C3 C3 G3 C3'), P('outdur', 'pos', 1, 256, 16), P('skiptime', 'pos', 0.25, 64, 4), ...one, ...gains, ...durs, ...pitches, ...texFlags()] });
  TX('texture motifs', { label: 'Motif Texture', modes: [[1, 'motifs on a harmonic field'], [5, 'motifs as written']], mode: 5, blurb: 'Your notes become a motif that the texture scatters around.',
    params: [...notes('motif', 'C4 D4 Eb4 G4'), P('outdur', 'pos', 1, 256, 16), P('packing', 'pos', 0.125, 16, 2), P('scatter', 'ratio', 0, 10, 0.5), P('tgrid', 'beatms', 0, 4, 0), ...one, ...gains, ...pitches, ...grp(),
      P('multlo', 'ratio', 0.1, 8, 0.5), P('multhi', 'ratio', 0.1, 8, 1.5), ...texFlags(), P('same_dur', 'bool', 0, 1, 0, { flag: '-d' })] });
  TX('texture decorated', { label: 'Decorated Line', modes: [[1, 'decorations on a field'], [5, 'free decorations']], mode: 5, blurb: 'Your notes are the melody line; the sound decorates every note with ornaments.',
    params: [...notes('decor', 'C4 G4 Eb4 D4'), P('outdur', 'pos', 1, 256, 16), P('skiptime', 'pos', 0.25, 64, 8), ...one, ...gains, ...durs, ...grp(8),
      P('gpsizlo', 'int', 1, 32, 2), P('gpsizhi', 'int', 1, 32, 5), P('gppaklo', 'ms', 5, 2000, 40), P('gppakhi', 'ms', 5, 4000, 120), P('gpranglo', 'int', 0, 48, 2), P('gpranghi', 'int', 0, 48, 7), P('centring', 'int', 0, 7, 0),
      ...texFlags(0, -1), P('fixed_step', 'bool', 0, 1, 0, { flag: '-d' }), P('vary_instr', 'bool', 0, 1, 0, { flag: '-i' }), P('discard_line', 'bool', 0, 1, 0, { flag: '-k' })] });

  // ---- Grain: edits on the "grains" (separate attacks) of a grainy sound ----
  const gflags = [P('len', 'secs', 0, 4, 0, { flag: '-b', omit: 0 }), P('gate', 'ratio', 0, 1, 0.3, { flag: '-l', brk: true }), P('minhole', 'secs', 0.032, 1, 0.032, { flag: '-h' }), P('winsize', 'ms', 0, 500, 0, { flag: '-t', omit: 0 }), P('skip_last', 'bool', 0, 1, 0, { flag: '-x' })];
  const GR = (key, spec) => add(key, { group: 'Grain', ports: 1, ...spec, params: [...spec.params, ...gflags] });
  GR('grain reorder', { label: 'Grain Reorder', blurb: 'Re-sequences the grains by a code like "adb:c" (a = grain 1…).', params: [P('code', 'text', 0, 0, 'acb:b')] });
  GR('grain rerhythm', { label: 'Grain Rerhythm', stretches: true, modes: [[1, 'each grain in turn'], [2, 'every grain at every retiming']], mode: 1, blurb: 'New gaps between grain onsets, from a list of multipliers.', params: [P('multfile', 'numlist', 0, 1000, '1 0.5 0.5 2')] });
  GR('grain reverse', { label: 'Grain Reverse', blurb: 'Reverses the order of the grains, not the grains themselves.', params: [] });
  GR('grain repitch', { label: 'Grain Repitch', modes: [[1, 'each grain in turn'], [2, 'every grain at every pitch']], mode: 1, blurb: 'Repitches grains through a list of notes. Type them or follow a Spindle synth.',
    params: [P('transpfile', 'notefile', 0, 127, 'C4 Eb4 G4 C5', { format: 'semilist' })] });
  GR('grain timewarp', { label: 'Grain Timewarp', stretches: true, blurb: 'Stretches the time between grains without stretching the grains.', params: [P('ratio', 'ratio', 0.05, 16, 2)] });
  GR('grain omit', { label: 'Grain Omit', blurb: 'Keeps K grains out of every N.', params: [P('keep', 'int', 1, 32, 1, { brk: true }), P('out_of', 'int', 2, 64, 2)] });
  GR('grain duplicate', { label: 'Grain Duplicate', stretches: true, blurb: 'Repeats every grain N times.', params: [P('N', 'int', 1, 16, 2, { brk: true })] });
  add('grain align', { group: 'Grain', ports: 2, label: 'Grain Align', blurb: 'Retimes B’s grains to land on A’s grain onsets.', params: [P('offset', 'secs', 0, 4, 0), P('gate2', 'ratio', 0, 1, 0.3, { brk: true }), ...gflags] });

  // ---- Extend: iterate, freeze, and note-driven repeats ----
  add('extend iterate', { group: 'Extend', ports: 1, stretches: true, label: 'Iterate', blurb: 'Fluid repeats of the whole sound, with random pitch and level drift.',
    modes: [[1, 'for a duration'], [2, 'N repeats']], mode: 1,
    params: [P('outduration', 'pos', 1, 256, 16, { modes: [1] }), P('repetitions', 'int', 1, 200, 8, { modes: [2] }), P('delay', 'pos', 0, 16, 0, { flag: '-d', omit: 0 }), P('rand', 'ratio', 0, 1, 0, { flag: '-r' }),
      P('pshift', 'semitones', 0, 12, 0, { flag: '-p' }), P('ampcut', 'ratio', 0, 1, 0, { flag: '-a' }), P('fade', 'ratio', 0, 1, 0, { flag: '-f' }), P('gain', 'ratio', 0, 1, 0, { flag: '-g' }), P('seed', 'int', 0, 9999, 1, { flag: '-s' })] });
  add('extend freeze', { group: 'Extend', ports: 1, stretches: true, label: 'Freeze Segment', blurb: 'Freezes a segment by fluid iteration.',
    modes: [[1, 'for a duration'], [2, 'N repeats']], mode: 1,
    params: [P('outduration', 'pos', 1, 256, 16, { modes: [1] }), P('repetitions', 'int', 1, 200, 16, { modes: [2] }), P('delay', 'pos', 0.0625, 8, 0.25), P('rand', 'ratio', 0, 1, 0.2), P('pshift', 'semitones', 0, 12, 0),
      P('ampcut', 'ratio', 0, 1, 0), P('start', 'pos', 0, 64, 0.5), P('end', 'pos', 0.0625, 64, 1), P('gain', 'gain', 0.25, 4, 1), P('seed', 'int', 0, 9999, 1, { flag: '-s' })] });
  add('extend sequence', { group: 'Extend', ports: 1, stretches: true, label: 'Play Notes', blurb: 'Plays the sound at the time, pitch and loudness of each note: follow a Spindle synth to turn any clip into its instrument.',
    params: [P('sequence', 'notefile', 0, 127, 'C4 E4 G4 C5', { format: 'sequence' }), P('attenuation', 'ratio', 0.01, 1, 0.8)] });
  add('extend repetitions', { group: 'Extend', ports: 1, stretches: true, label: 'Repeat at Notes', blurb: 'Retriggers the sound at each note time: on the beat grid, or wherever a Spindle synth played.',
    params: [P('times', 'notefile', 0, 127, 'C4 C4 C4 C4', { format: 'times' }), P('level', 'ratio', 0, 1, 0.8, { brk: true })] });

  // ---- Release 8 oddities ----
  const R8 = (key, spec) => add(key, { group: 'Release 8', ports: 1, ...spec });
  R8('hover hover', { group: 'Granular', label: 'Hover', stretches: true, blurb: 'Zigzag-reads around a point at an audio-rate frequency: buzzing, hovering textures.',
    params: [P('frq', 'hz', 0.5, 500, 8, { brk: true, pitchy: true }), P('loc', 'pos', 0, 64, 1, { brk: true }), P('frqrand', 'ratio', 0, 1, 0.1, { brk: true }), P('locrand', 'ratio', 0, 1, 0.1, { brk: true }), P('splice', 'ms', 0.1, 50, 2), P('dur', 'pos', 1, 256, 16)] });
  R8('wrappage wrappage', { group: 'Granular', label: 'Wrappage', blurb: 'Brassage’s big sibling: ranged grain size, pitch, density and amp, spread over stereo.',
    params: [P('centre', 'ratio', 0, 2, 1.5, { brk: true }), lit('outchans', '2'), P('spread', 'ratio', 0, 2, 2, { brk: true }), P('depth', 'ratio', 0, 1, 1, { brk: true }),
      P('veloc', 'ratio', 0, 4, 1, { brk: true }), P('hveloc', 'ratio', 0, 4, 1, { brk: true }), P('dens', 'ratio', 0.1, 8, 2, { brk: true }), P('hdens', 'ratio', 0.1, 8, 3, { brk: true }),
      P('gsize', 'ms', 5, 500, 40, { brk: true }), P('hgsize', 'ms', 5, 500, 90, { brk: true }), P('pshift', 'semitones', -24, 24, 0, { brk: true, pitchy: true }), P('hpshift', 'semitones', -24, 24, 0, { brk: true }),
      P('amp', 'gain', 0, 1, 0.7, { brk: true }), P('hamp', 'gain', 0, 1, 1, { brk: true }), P('bsplice', 'ms', 0, 50, 5), P('hbsplice', 'ms', 0, 50, 5), P('esplice', 'ms', 0, 50, 5), P('hesplice', 'ms', 0, 50, 5),
      P('range', 'ms', 0, 2000, 0, { brk: true }), P('jitter', 'ratio', 0, 1, 0.5, { brk: true }), P('outlength', 'secs', 0, 600, 0)] });
  R8('shrink shrink', { group: 'Rhythm', label: 'Shrink', stretches: true, blurb: 'Repeats the sound, shortening it every time: a classic accelerating bounce.',
    modes: [[1, 'shrink from the end'], [2, 'shrink around the middle'], [3, 'shrink from the start'], [4, 'shrink around a time']], mode: 1,
    params: [P('time', 'pos', 0, 64, 1, { modes: [4] }), P('shrinkage', 'ratio', 0.1, 0.99, 0.8), P('gap', 'pos', 0.25, 64, 16), P('contract', 'ratio', 0.1, 1, 0.9), P('dur', 'pos', 1, 256, 32), P('spl', 'ms', 1, 50, 5),
      P('small', 'secs', 0, 2, 0, { flag: '-s', omit: 0 }), P('min', 'secs', 0, 2, 0, { flag: '-m', omit: 0 }), P('rnd', 'ratio', 0, 1, 0, { flag: '-r', omit: 0 }), P('equalise', 'bool', 0, 1, 0, { flag: '-n' }), P('inverse', 'bool', 0, 1, 0, { flag: '-i' })] });
  R8('glisten glisten', { group: 'Spectral', domain: 'spectral', label: 'Glisten', blurb: 'Splits the spectrum into random sets of channels and plays them one after another: shimmering.',
    params: [P('grpdiv', 'enum', 2, 64, 8, { options: [[2, '2 sets'], [4, '4 sets'], [8, '8 sets'], [16, '16 sets'], [32, '32 sets'], [64, '64 sets']] }), P('setdur', 'int', 1, 1024, 8), P('pitchshift', 'semitones', 0, 12, 0, { flag: '-p' }),
      P('durrand', 'ratio', 0, 1, 0, { flag: '-d' }), P('divrand', 'ratio', 0, 1, 0, { flag: '-v' })] });
  R8('tremolo tremolo', { group: 'Envelope', label: 'Tremolo', modes: [[1, 'linear frequency changes'], [2, 'log (pitch-like) changes']], mode: 1, blurb: 'Tremolo with a “fineness” that narrows each pulse.',
    params: [P('frq', 'hz', 0, 500, 6, { brk: true }), P('depth', 'ratio', 0, 1, 1, { brk: true }), P('gain', 'ratio', 0, 1, 1, { brk: true }), P('fineness', 'int', 1, 20, 2)] });
  R8('packet packet', { group: 'Grain', label: 'Packet', stretches: true, modes: [[1, 'find a packet'], [2, 'force a packet']], mode: 2, blurb: 'Cuts a single enveloped wave-packet out of the sound. Feed it to Pitched FOF Line.',
    params: [P('times', 'pos', 0, 64, 1), P('mindur', 'ms', 1, 2000, 200, { modes: [1] }), P('dur', 'ms', 1, 2000, 200, { modes: [2] }), P('narrowing', 'ratio', 0.01, 1000, 1), P('centring', 'ratio', -1, 1, 0),
      P('normalise', 'bool', 0, 1, 0, { flag: '-n' }), P('true_peak', 'bool', 0, 1, 0, { flag: '-f' }), P('shift', 'bool', 0, 1, 0, { flag: '-s' })] });
  R8('spike spike', { group: 'Envelope', label: 'Spike', blurb: 'Re-envelopes the sound to spike at a peak.',
    params: [P('peak', 'pos', 0, 64, 2), P('upslope', 'ratio', 1, 100, 4), P('downslope', 'ratio', 1, 100, 4), P('raise', 'bool', 0, 1, 0, { flag: '-n' })] });   // -m/-d are in the usage text but this build rejects them
  R8('distshift distshift', { label: 'Half-cycle Shift', group: 'Distort', modes: [[1, 'shift alternate half-cycles'], [2, 'swap alternate half-cycles']], mode: 1, blurb: 'Shifts or swaps alternate half-wavecycle groups.',
    params: [P('grpcnt', 'int', 1, 64, 2), P('shift', 'int', 1, 64, 1, { modes: [1] })] });
  R8('distrep distrep', { label: 'Waveset Repeat (spliced)', group: 'Distort', modes: [[1, 'stretch'], [2, 'keep length']], mode: 1, blurb: 'Waveset repeat with short splices between blocks: smoother.',
    params: [P('multiplier', 'int', 2, 16, 2), P('cyclecnt', 'int', 1, 64, 4), P('skipcycles', 'int', 0, 200, 0, { flag: '-k' }), P('splicelen', 'ms', 1, 100, 15, { flag: '-s' })] });
  R8('distmore double', { label: 'Waveset Octaves', group: 'Distort', blurb: 'Doubles (or quadruples…) each waveset’s frequency.', params: [P('mult', 'int', 1, 4, 1)] });
  const marks = P('marklist', 'marklist', 0, 0, 'onsets');
  R8('distmore segszig', { label: 'Segment Zigzag', group: 'Distort', stretches: true, modes: [[1, 'zigzag across tails'], [2, 'zigzag the whole sound'], [3, 'whole sound, set duration']], mode: 2,
    blurb: 'Zigzags back and forth across segments. Mode 1 uses heads/tails found from transients or the beat grid.',
    params: [P('marklist', 'marklist', 0, 0, 'onsets', { modes: [1] }), P('repets', 'int', 1, 64, 4, { brk: true }), P('dur', 'pos', 1, 256, 16, { modes: [3] }), P('shrinkto', 'ms', 0, 2000, 0, { flag: '-s', omit: 0 }),
      P('prop', 'ratio', 0.01, 1, 1, { flag: '-p', brk: true }), P('log', 'bool', 0, 1, 0, { flag: '-l', modes: [1, 2] })] });
  R8('distmore segsbkwd', { label: 'Reverse Segments', group: 'Distort', modes: [[1, 'tails'], [2, 'heads'], [3, 'head+tail pairs'], [4, 'H & T+H+T'], [5, 'H+T+H+T'], [6, 'H & T+H+T+H+T'], [7, 'H+T ×3'], [8, 'H & T+H ×3'], [9, 'H+T ×4']], mode: 3,
    blurb: 'Reverses sets of segments. Heads/tails come from transients or the beat grid.', params: [marks] });
  R8('distmore bright', { label: 'Sort by Brightness', group: 'Distort', modes: [[1, 'heads, tails cut to size'], [2, 'heads and tails'], [3, 'tails only']], mode: 2,
    blurb: 'Reorders segments from dull to bright (zero-crossing rate).', params: [marks, P('splicelen', 'ms', 1, 100, 15, { flag: '-s' }), P('decreasing', 'bool', 0, 1, 0, { flag: '-d' })] });
  R8('newdelay newdelay', { label: 'Pitched Delay', group: 'Delay & space', blurb: 'A resonant delay tuned to a pitch: sequence it, or follow a synth’s notes.',
    params: [P('midipitch', 'midi', 12, 108, 48, { brk: true, pitchy: true }), P('mix', 'ratio', 0, 1, 0.5), P('feedback', 'ratio', 0, 0.99, 0.6)] });
  R8('iterfof iterfof', { group: 'Pitch', label: 'Pitched FOF Line', stretches: true, modes: [[3, 'MIDI line, glide'], [4, 'MIDI line, step']], mode: 4,
    blurb: 'Iterates the input (best: a short packet or grain) along a melody. Follow a synth in step mode.',
    params: [P('linedata', 'midi', 12, 108, 60, { brk: true, pitchy: true }), P('outduration', 'pos', 1, 256, 16), P('prand', 'semitones', 0, 2, 0, { flag: '-p' }), P('ampcut', 'ratio', 0, 1, 0, { flag: '-a' }),
      P('rand', 'ratio', 0, 1, 0, { flag: '-r' }), P('vibmin', 'hz', 0, 20, 0, { flag: '-v', omit: 0 }), P('vibmax', 'hz', 0, 20, 0, { flag: '-V', omit: 0 }), P('depmin', 'semitones', 0, 4, 0, { flag: '-d', omit: 0 }),
      P('depmax', 'semitones', 0, 4, 0, { flag: '-D', omit: 0 }), P('seed', 'int', 0, 9999, 1, { flag: '-s' })] });
  R8('cantor set', { group: 'Rhythm', label: 'Cantor Holes', stretches: true, modes: [[1, 'holes as % of segment'], [2, 'holes of fixed length'], [3, 'vibrato layers']], mode: 1,
    blurb: 'Cuts a hole in the middle third, then the middle of each remaining third… a fractal stutter.',
    params: [P('holesize', 'ratio', 1, 99, 33, { modes: [1] }), P('holedur', 'secs', 0.01, 4, 0.25, { modes: [2] }), P('holelev', 'ratio', 0, 1, 0, { modes: [3] }), P('holedig', 'ratio', 0.01, 1, 0.5, { modes: [1, 2] }), P('holedig_repets', 'int', 1, 32, 4, { modes: [3] }),
      P('depth_trig', 'ratio', 0.01, 1, 0.5, { modes: [1, 2] }), P('layercnt', 'int', 1, 8, 3, { modes: [3] }), P('splicelen', 'ms', 1, 50, 5, { modes: [1, 2] }), P('layerdec', 'ratio', 0.01, 1, 0.5, { modes: [3] }),
      P('maxdur', 'pos', 1, 256, 16), P('extend', 'bool', 0, 1, 0, { flag: '-e', modes: [1, 2] })] });

  /* ================= PHASE 4: space, filters, envelopes, rhythm, spectral finishing ================= */
  // ---- Delay & space ----
  const DS = (key, spec) => add(key, { group: 'Delay & space', ports: 1, ...spec });
  DS('modify space', { label: 'Stereo Space', modes: [[1, 'pan (mono in)'], [2, 'mirror (swap L/R)'], [4, 'narrow / widen']], mode: 1, inChans: { 1: 1, 2: 2, 4: 2 },
    blurb: 'Pan a sound around the stereo field (sequence it, follow notes, or draw it), mirror it, or narrow the image.',
    params: [P('pan', 'pan', -1, 1, 0, { brk: true, modes: [1] }), P('prescale', 'gain', 0.1, 1, 0.7, { flag: '-p', modes: [1] }), P('narrowing', 'ratio', -1, 1, 0.5, { modes: [4] })] });
  DS('modify shudder', { label: 'Shudder', inChans: 2, blurb: 'Random stereo shudders (quick dips and swells) spread across the field.',
    params: [P('starttime', 'pos', 0, 64, 0), P('frq', 'hz', 0.1, 60, 8, { brk: true }), P('scatter', 'ratio', 0, 1, 0.5, { brk: true }), P('stereo_spread', 'ratio', 0, 1, 1, { brk: true }),
      P('mindepth', 'ratio', 0, 1, 0.3, { brk: true }), P('maxdepth', 'ratio', 0, 1, 1, { brk: true }), P('minwidth', 'secs', 0.02, 2, 0.05, { brk: true }), P('maxwidth', 'secs', 0.02, 2, 0.2, { brk: true }), P('balance', 'bool', 0, 1, 1, { flag: '-b' })] });
  DS('spin stereo', { label: 'Spin', mode: 1, inChans: 2, blurb: 'Spins the stereo image around the listener, with optional doppler shift on the moving edges.',
    params: [P('rate', 'hz', -20, 20, 0.5, { brk: true }), P('dopl', 'semitones', 0, 12, 0.5), P('xbuf', 'ratio', 1, 8, 1), P('boost', 'ratio', 1, 4, 1, { flag: '-b' }), P('atten', 'ratio', 0.1, 1, 1, { flag: '-a' })] });
  DS('tapdelay', { label: 'Tap Delay', stretches: true, blurb: 'Multi-tap delay. Taps are spaced in beats so they land on the grid, panned alternately left and right.',
    params: [P('tapgain', 'gain', 0.01, 2, 0.5), P('feedback', 'ratio', -0.99, 0.99, 0.3), P('mix', 'ratio', 0, 0.99, 0.5), P('taps', 'gen', 0, 0, 'taps', { gen: 'taps' }), P('trailtime', 'pos', 0, 64, 4),
      P('tapcount', 'int', 1, 32, 6, { virtual: true, label: { all: 'taps' } }), P('spacing', 'pos', 0.0625, 8, 0.75, { virtual: true, label: { all: 'spacing' } }),
      P('decay', 'ratio', 0.1, 1, 0.7, { virtual: true, label: { all: 'decay per tap' } }), P('spread', 'ratio', 0, 1, 0.8, { virtual: true, label: { all: 'stereo spread' } })] });
  DS('cascade cascade', { label: 'Cascade', stretches: true, modes: [[1, 'echoes in place'], [2, 'echoes pan to the right'], [3, 'echoes alternate L/R']], mode: 3, inChans: { 2: 1, 3: 1 },
    blurb: 'Each segment of the sound throws its own echo-set, superimposed on the source.',
    params: [P('clipsize', 'secs', 0.005, 10, 0.25, { brk: true }), P('echos', 'int', 1, 64, 6, { brk: true }), P('clipmax', 'secs', 0, 10, 0), P('echosmax', 'int', 0, 64, 0, { flag: '-e', omit: 0 }),
      P('rand', 'ratio', 0, 1, 0, { flag: '-r', brk: true, omit: 0 }), P('seed', 'int', 0, 9999, 1, { flag: '-s' }), P('linear', 'bool', 0, 1, 0, { flag: '-l' }), P('normalise', 'bool', 0, 1, 0, { flag: '-n' })] });
  DS('modify convolve', { label: 'Convolve', group: 'Combine', ports: 2, mode: 1, match: true, maxB: 0.3, stretches: true,
    blurb: 'Convolves A with B: use a short B (a room tap, a clap, a drum) as an impulse response. CDP convolves sample by sample, so B is trimmed to 0.3 s.', params: [] });
  DS('filter phasing', { label: 'Phaser', modes: [[1, 'allpass (phase shift)'], [2, 'phasing']], mode: 2, blurb: 'Allpass phase shift, or a phasing sweep: draw or sequence the delay.',
    params: [P('gain', 'ratio', -1, 0.99, 0.6), P('delay', 'ms', 0.05, 50, 2, { brk: true }), P('tail', 'secs', 0, 10, 0, { flag: '-t' }), P('prescale', 'gain', 0, 1, 1, { flag: '-s' }), P('linear', 'bool', 0, 1, 0, { flag: '-l' })] });

  // ---- Filters ----
  const FL = (key, spec) => add(key, { group: 'Filter', ports: 1, ...spec });
  const fmodes = [[1, 'notch'], [2, 'band-pass'], [3, 'low-pass'], [4, 'high-pass']];
  FL('filter fixed', { label: 'Shelf / Band EQ', modes: [[1, 'boost/cut below'], [2, 'boost/cut above'], [3, 'boost/cut a band']], mode: 3, blurb: 'Simple fixed EQ: a low shelf, high shelf or band.',
    params: [P('bwidth', 'hz', 10, 10000, 400, { modes: [3] }), P('boostcut', 'db', -60, 24, 6), P('freq', 'hz', 20, 20000, 1000, { pitchy: true }), P('tail', 'secs', 0, 10, 0, { flag: '-t' }), P('prescale', 'gain', 0.01, 1, 1, { flag: '-s' })] });
  FL('filter variable', { label: 'Moving Filter', modes: fmodes, mode: 2, blurb: 'A notch, band, low or high pass whose frequency moves. Follow notes to make the filter sing the melody.',
    params: [P('acuity', 'ratio', 0.0001, 1, 0.05, { brk: true }), P('gain', 'gain', 0.001, 20, 1), P('frq', 'hz', 20, 20000, 800, { brk: true, pitchy: true }), P('tail', 'secs', 0, 10, 0, { flag: '-t' })] });
  FL('filter sweeping', { label: 'Sweep Filter', modes: fmodes, mode: 2, blurb: 'Filter that sweeps between two frequencies at a set rate.',
    params: [P('acuity', 'ratio', 0.0001, 1, 0.05, { brk: true }), P('gain', 'gain', 0.001, 20, 1), P('lofrq', 'hz', 20, 20000, 200, { brk: true, pitchy: true }), P('hifrq', 'hz', 20, 20000, 4000, { brk: true, pitchy: true }),
      P('sweepfrq', 'hz', 0, 200, 0.5, { brk: true }), P('tail', 'secs', 0, 10, 0, { flag: '-t' }), P('phase', 'ratio', 0, 1, 0.25, { flag: '-p' })] });
  FL('filter varibank', { label: 'Resonant Chords', mode: 2, blurb: 'A bank of tuned resonators playing your chords: type a chord, or follow a synth and the filter changes chord with it.',
    params: [P('data', 'notefile', 0, 127, 'C3 G3 Eb4 Bb4', { format: 'varibank' }), P('Q', 'ratio', 1, 2000, 120, { brk: true }), P('gain', 'gain', 0.01, 50, 4), P('tail', 'secs', 0, 10, 1, { flag: '-t' }),
      P('harmonics', 'int', 1, 16, 3, { flag: '-h' }), P('rolloff', 'db', -96, 0, -6, { flag: '-r' }), P('double', 'bool', 0, 1, 0, { flag: '-d' })] });
  FL('filter randombank', { program: 'filter varibank', nomode: true, label: 'Random Filter Bank', modes: [[1, 'fixed bank'], [2, 'bank that moves']], mode: 1,
    blurb: 'CDP’s filtrage rolls a random bank of resonant filters (in a pitch range), then varibank plays the sound through it.',
    pre: ['filtrage filtrage {mode} filt.txt {preflags}'], io: ['2', '{in}', '{out}'],
    params: [P('indur', 'indur', 0, 0, 0, { pre: true }), P('cnt', 'int', 1, 64, 12, { pre: true, label: { all: 'filters' } }), P('min', 'midi', 0, 127, 36, { pre: true, label: { all: 'lowest' } }), P('max', 'midi', 0, 127, 96, { pre: true, label: { all: 'highest' } }),
      P('distrib', 'ratio', 0.1, 10, 1, { pre: true }), P('rand', 'ratio', 0, 1, 0.5, { pre: true }), P('ampmin', 'ratio', 0.01, 1, 0.3, { pre: true }), P('amprand', 'ratio', 0, 1, 0.5, { pre: true }), P('ampdistrib', 'ratio', -1, 1, 0, { pre: true }),
      P('timestep', 'pos', 0.25, 32, 2, { pre: true, modes: [2] }), P('timerand', 'ratio', 0, 1, 0.3, { pre: true, modes: [2] }), P('seed', 'int', 0, 9999, 1, { pre: true, flag: '-s' }),
      lit('data', 'filt.txt'), P('Q', 'ratio', 1, 2000, 80, { brk: true }), P('gain', 'gain', 0.01, 50, 3), P('tail', 'secs', 0, 10, 1, { flag: '-t' })] });
  FL('filter iterated', { label: 'Iterated Filter', mode: 2, stretches: true, maxA: 0.75, blurb: 'Repeats the sound, filtering it again on every pass through resonators on your notes. Uses the first 3/4 second of the input (a hit, a note, a word).',
    params: [P('datafile', 'notefile', 0, 127, 'C3 G3 D4', { format: 'pitchamp' }), P('Q', 'ratio', 1, 2000, 40), P('gain', 'gain', 0.01, 20, 1), P('delay', 'pos', 0.0625, 8, 0.5), P('dur', 'pos', 1, 256, 16),
      P('prescale', 'gain', 0, 1, 0, { flag: '-s' }), P('rand', 'ratio', 0, 1, 0, { flag: '-r', omit: 0 }), P('pshift', 'semitones', 0, 12, 0, { flag: '-p', omit: 0 }), P('ashift', 'ratio', 0, 1, 0, { flag: '-a', omit: 0 }),
      P('double', 'bool', 0, 1, 0, { flag: '-d' }), P('expdecay', 'bool', 0, 1, 1, { flag: '-e' })] });

  // ---- Envelope & dynamics ----
  const EN = (key, spec) => add(key, { group: 'Envelope', ports: 1, ...spec });
  const curve = (name, def = 1, o = {}) => P(name, 'enum', 0, 1, def, { options: [[0, 'linear'], [1, 'exponential']], ...o });
  EN('envel swell', { label: 'Swell', blurb: 'Fades in to a peak moment, then out again.', params: [P('peaktime', 'pos', 0, 64, 2), curve('peaktype')] });
  EN('envel attack', { label: 'Attack Boost', modes: [[1, 'where the level first passes the gate'], [3, 'at an exact time'], [4, 'at the loudest point']], mode: 1, blurb: 'Emphasises the attack of a sound.',
    params: [P('gate', 'ratio', 0, 1, 0.05, { modes: [1] }), P('time', 'pos', 0, 64, 0, { modes: [3] }), P('gain', 'ratio', 1, 20, 3, { underPeak: true }), P('onset', 'ms', 5, 500, 10), P('decay', 'ms', 5, 2000, 80), curve('envtype', 1, { flag: '-t' })] });
  EN('envel dovetail', { label: 'Fade In/Out', mode: 1, blurb: 'Fades the start and end.', params: [P('infadedur', 'pos', 0, 32, 0.25), P('outfadedur', 'pos', 0, 32, 1), curve('intype'), curve('outtype')] });
  EN('envel curtail', { label: 'Curtail', modes: [[1, 'fade between two times'], [2, 'fade over a duration'], [3, 'fade to the end']], mode: 1, blurb: 'Fades to silence at some point inside the sound.',
    params: [P('fadestart', 'pos', 0, 64, 2), P('fadeend', 'pos', 0.0625, 64, 4, { modes: [1] }), P('fadedur', 'pos', 0.0625, 64, 1, { modes: [2] }), curve('envtype')] });
  EN('envnu expdecay', { label: 'Exponential Decay', blurb: 'An exponential decay to zero between two times.', params: [P('starttime', 'pos', 0, 64, 0), P('endtime', 'pos', 0.25, 256, 4)] });
  EN('envnu peakchop', { label: 'Peak Chop', mode: 1, stretches: true, blurb: 'Isolates the peaks and replays them in time with the project: one event every N beats.',
    params: [P('wsize', 'ms', 1, 64, 50), P('pkwidth', 'ms', 1, 500, 20, { brk: true }), P('risetime', 'ms', 1, 200, 10, { brk: true }), P('tempo', 'permin', 0.0625, 8, 0.5, { brk: true, label: { all: 'one every' } }),
      P('gain', 'ratio', 0, 1, 1, { brk: true }), P('gate', 'ratio', 0, 1, 0, { flag: '-g' }), P('skew', 'ratio', 0, 1, 0.25, { flag: '-q' }), P('scatter', 'ratio', 0, 1, 0, { flag: '-s', brk: true }),
      P('norm', 'ratio', 0, 1, 0, { flag: '-n', brk: true }), P('repeat', 'int', 0, 64, 0, { flag: '-r', brk: true }), P('miss', 'int', 0, 64, 0, { flag: '-m', brk: true })] });
  EN('tremenv tremenv', { label: 'Tremolo after Peak', blurb: 'Tremolo that narrows as the sound decays from its peak.', params: [P('frq', 'hz', 0, 500, 8, { brk: true }), P('depth', 'ratio', 0, 1, 1, { brk: true }), P('winsize', 'ms', 1, 40, 20), P('fineness', 'int', 1, 20, 2)] });
  EN('gate gate', { label: 'Gate', modes: [[1, 'replace quiet parts with silence'], [2, 'cut quiet parts out']], mode: 1, blurb: 'Removes low-level sound.', params: [P('gatelevel', 'db', -96, 0, -40)] });
  EN('flatten flatten', { label: 'Flatten', blurb: 'Evens out the level of each element (syllable, note).', params: [P('elementsize', 'secs', 0.01, 10, 0.2), P('shoulder', 'ms', 20, 500, 20), P('tail', 'secs', 0, 10, 0, { flag: '-t' })] });
  EN('constrict constrict', { label: 'Constrict Silence', stretches: true, blurb: 'Shortens the silent gaps; over 100 overlaps the sounds either side.', params: [P('constriction', 'ratio', 0, 200, 50)] });
  EN('quirk quirk', { label: 'Quirk', group: 'Distort', modes: [[1, 'per half-cycle'], [2, 'over the whole signal']], mode: 1, blurb: 'Raises the samples to a power: under 1 exaggerates, over 1 smooths.', params: [P('powfac', 'ratio', 0.01, 100, 0.5)] });
  EN('clip clip', { label: 'Clip', group: 'Distort', modes: [[1, 'clip at a level'], [2, 'clip each half-wave at a fraction']], mode: 1, blurb: 'Hard clipping.',
    params: [P('level', 'peakrel', 0.01, 1, 0.3, { modes: [1], label: { all: 'level (of peak)' } }), P('fraction', 'ratio', 0.001, 1, 0.5, { modes: [2] })] });

  // ---- Rhythm & edit ----
  const RH = (key, spec) => add(key, { group: 'Rhythm', ports: 1, ...spec });
  const cuts = P('cuts', 'marklist', 0, 0, 'onsets', { single: true });
  RH('bounce bounce', { label: 'Bounce', stretches: true, blurb: 'Accelerating repeats that decay, like a dropped ball.',
    params: [P('count', 'int', 1, 100, 12), P('startgap', 'pos', 0.0625, 16, 1), P('shorten', 'ratio', 0.1, 1, 0.8), P('endlevel', 'ratio', 0, 1, 0.1), P('ewarp', 'ratio', 0.1, 10, 1),
      P('min', 'secs', 0, 2, 0, { flag: '-s', omit: 0 }), P('trim_start', 'bool', 0, 1, 0, { flag: '-e' }), P('cut_overlaps', 'bool', 0, 1, 0, { flag: '-c' })] });
  RH('repeater repeater', { label: 'Hit Repeater', stretches: true, modes: [[1, 'repeat with a delay'], [3, 'accelerating, dimming (bouncing)']], mode: 1,
    blurb: 'Stutters the hits: every Nth transient repeats a few times, on a beat-spaced delay.',
    params: [P('datafile', 'gen', 0, 0, 'repeats', { gen: 'repeats' }), P('accel', 'ratio', 1, 8, 2, { modes: [3] }), P('warp', 'ratio', 0.1, 10, 1, { modes: [3] }), P('fade', 'ratio', 0.1, 10, 1, { modes: [3] }),
      P('rand', 'ratio', 1, 2, 1, { flag: '-r', brk: true }), P('prand', 'semitones', 0, 12, 0, { flag: '-p', brk: true }), 
      P('every', 'int', 1, 16, 2, { virtual: true, label: { all: 'every Nth hit' } }), P('seglen', 'pos', 0.0625, 4, 0.25, { virtual: true, label: { all: 'piece length' } }),
      P('count', 'int', 1, 32, 3, { virtual: true, label: { all: 'repeats' } }), P('gap', 'pos', 0.0625, 4, 0.25, { virtual: true, label: { all: 'delay' } })] });
  RH('stutter stutter', { label: 'Stutter', stretches: true, blurb: 'Slices at the hits (or the grid), then plays random cut-down pieces of the slices: speech stutter.',
    params: [P('datafile', 'marklist', 0, 0, 'onsets', { single: true }), P('dur', 'pos', 1, 256, 16), P('segjoins', 'int', 1, 8, 1), P('silprop', 'ratio', 0.05, 1, 0.25), P('silmin', 'secs', 0, 2, 0.05), P('silmax', 'secs', 0, 4, 0.2),
      P('seed', 'int', 0, 9999, 1), P('trans', 'semitones', 0, 12, 0, { flag: '-t' }), P('atten', 'ratio', 0, 1, 0, { flag: '-a' }), P('bias', 'ratio', -1, 1, 0, { flag: '-b' }), P('mindur', 'ms', 9, 1000, 30, { flag: '-m' }), P('permute', 'bool', 0, 1, 1, { flag: '-p' })] });
  RH('scramble scramble', { label: 'Waveset Scramble', group: 'Distort', stretches: true,
    modes: [[1, 'random order'], [2, 'permuted order'], [3, 'falling pitch'], [4, 'rising pitch'], [5, 'falling pitch, per slice'], [6, 'rising pitch, per slice'], [9, 'getting louder'], [10, 'getting quieter'], [11, 'louder, per slice'], [12, 'quieter, per slice']], mode: 2,
    blurb: 'Reorders the wavesets: at random, or sorted by size (pitch) or loudness, over the whole sound or per slice.',
    params: [P('dur', 'pos', 1, 256, 8, { modes: [1, 2] }), P('cuts', 'marklist', 0, 0, 'onsets', { single: true, modes: [5, 6, 11, 12] }), P('seed', 'int', 0, 256, 1),
      P('cnt', 'int', 1, 256, 1, { flag: '-c' }), P('trns', 'semitones', 0, 12, 0, { flag: '-t', brk: true }), P('atten', 'ratio', 0, 1, 0, { flag: '-a', brk: true })] });
  RH('sorter sorter', { label: 'Sorter', padEnd: 0.25, modes: [[1, 'crescendo'], [2, 'decrescendo'], [3, 'accelerando'], [4, 'ritardando'], [5, 'random']], mode: 1, blurb: 'Chops into elements and sorts them by loudness or length.',
    params: [P('esiz', 'secs', 0, 4, 0.1), P('seed', 'int', 0, 9999, 1, { modes: [5] }), P('smooth', 'ms', 0, 100, 5, { flag: '-s' })] });
  RH('verges verges', { label: 'Verges', blurb: 'At each hit, a brief glide up or down into the note.',
    params: [P('times', 'marklist', 0, 0, 'onsets', { single: true }), P('transp', 'semitones', -24, 24, 5, { flag: '-t', brk: true }), P('exp', 'ratio', 1, 8, 1, { flag: '-e', brk: true }), P('dur', 'ms', 10, 1000, 100, { flag: '-d', brk: true }),
      P('boost', 'bool', 0, 1, 0, { flag: '-b' })] });
  RH('splinter splinter', { label: 'Splinter', stretches: true, modes: [[1, 'splinters lead in, pitch moves'], [2, 'splinters emerge, pitch moves'], [3, 'splinters lead in'], [4, 'splinters emerge']], mode: 4,
    blurb: 'A waveset group repeats and shrinks into splinters that lead into, or fly off from, the sound.',
    params: [P('target', 'pos', 0, 64, 1), P('wcnt', 'int', 1, 256, 8), P('shrcnt', 'int', 1, 256, 16), P('ocnt', 'int', 0, 256, 8), P('p1', 'hz', 0, 100, 0), P('p2', 'hz', 0, 100, 20),
      P('ecnt', 'int', 0, 256, 0, { flag: '-e', omit: 0 }), P('scv', 'ratio', 0.1, 10, 1, { flag: '-s' }), P('pcv', 'ratio', 0.1, 10, 1, { flag: '-p' }), P('rand', 'ratio', 0, 1, 0, { flag: '-r', omit: 0 })] });
  RH('motor motor', { label: 'Motor', mode: 1, stretches: true, blurb: 'Fast inner pulses under slower pulsed swells, both locked to the beat.',
    params: [P('dur', 'pos', 1, 256, 16), P('freq', 'hzbeats', 0.0625, 2, 0.125, { brk: true, label: { all: 'inner pulse every' } }), P('pulse', 'hzbeats', 0.25, 16, 1, { brk: true, label: { all: 'outer pulse every' } }),
      P('fratio', 'ratio', 0.05, 1, 0.5, { brk: true }), P('pratio', 'ratio', 0.05, 1, 0.8, { brk: true }), P('sym', 'ratio', 0, 1, 0.5, { brk: true }),
      P('jitter', 'semitones', 0, 3, 0, { flag: '-j', omit: 0 }), P('tremor', 'ratio', 0, 1, 0, { flag: '-t', omit: 0 }), P('bite', 'ratio', 0.1, 10, 3, { flag: '-b' }), P('seed', 'int', 0, 256, 1, { flag: '-s' })] });

  // ---- Spectral finishing ----
  const SF = (key, spec) => add(key, { group: 'Spectral', domain: 'spectral', ports: 1, ...spec });
  SF('specnu rand', { label: 'Shuffle Windows', blurb: 'Randomises the order of the spectral windows, locally or across the whole sound.',
    params: [P('timescale', 'secs', 0, 4, 0.5, { flag: '-t', brk: true, omit: 0 }), P('grouping', 'int', 1, 64, 1, { flag: '-g' })] });
  SF('specnu squeeze', { label: 'Spectral Squeeze', blurb: 'Squeezes the spectrum towards a centre frequency.', params: [P('centrefrq', 'hz', 20, 10000, 800, { brk: true, pitchy: true }), P('squeeze', 'ratio', 0.01, 0.99, 0.5, { brk: true })] });
  SF('specnu remove', { label: 'Remove Note', modes: [[1, 'remove the note'], [2, 'keep only the note']], mode: 1, blurb: 'Removes a pitch and its harmonics, or keeps only them.',
    params: [P('midimin', 'midi', 0, 127, 59), P('midimax', 'midi', 0, 127, 61), P('rangetop', 'hz', 100, 20000, 8000), P('atten', 'ratio', 0, 1, 1)] });
  SF('caltrain caltrain', { label: 'Upper Blur', blurb: 'Time-blurs only the top of the spectrum: the body stays clear, the air smears.',
    params: [P('blurfact', 'secs', 0.01, 10, 0.5), P('blurabov', 'hz', 100, 15000, 2000), P('locut', 'hz', 0, 1000, 0, { flag: '-l', omit: 0 })] });
  SF('superaccu superaccu', { label: 'Super Sustain', modes: [[1, 'free'], [2, 'tuned to the tempered scale']], mode: 1, blurb: 'Holds every spectral band until louder data arrives: a resonant sustain, optionally gliding.',
    params: [P('decay', 'ratio', 0.01, 1, 1, { flag: '-d', omit: 1 }), P('glis', 'ratio', -11.7, 11.7, 0, { flag: '-g', omit: 0 }), P('reassign', 'bool', 0, 1, 0, { flag: '-r' })] });
  SF('spectstr stretch', { label: 'Clean Stretch', stretches: true, blurb: 'Spectral time-stretch that suppresses the phasey artefacts of big stretches.',
    params: [P('timestretch', 'ratio', 1, 32, 4, { brk: true }), P('d_ratio', 'ratio', 0, 1, 0.5), P('d_rand', 'ratio', 0, 1, 0.5)] });
  SF('tunevary tunevary', { label: 'Tune to Chords', blurb: 'Replaces the spectrum’s partials with harmonics of your chords. Follow a synth and the sound re-tunes with it.',
    params: [P('template', 'notefile', 0, 127, 'C3 G3 E4', { format: 'template' }), P('focus', 'ratio', 0, 1, 1, { flag: '-f', brk: true }), P('clarity', 'ratio', 0, 1, 0.3, { flag: '-c', brk: true }),
      P('trace', 'int', 0, 512, 0, { flag: '-t', omit: 0 }), P('bcut', 'hz', 0, 1000, 0, { flag: '-b', omit: 0 })] });
  SF('spectune tune', { label: 'Auto-Tune', modes: [[1, 'nearest tempered note'], [3, 'nearest of your notes (any octave)']], mode: 1, blurb: 'Finds the sound’s main pitch and snaps it to the nearest note.',
    params: [P('tuning', 'pitchlist', 0, 127, 'C D E G A', { modes: [3] }), P('match', 'int', 1, 16, 5, { flag: '-m' }), P('intune', 'semitones', 0.05, 2, 1, { flag: '-i' })] });
  add('spectwin spectwin', { group: 'Spectral', domain: 'spectral', ports: 2, label: 'Spectral Twin', modes: [[1, 'formants × formants'], [2, 'formants × whole of B'], [3, 'whole of A × formants'], [4, 'whole × whole']], mode: 1,
    blurb: 'Combines the spectral envelopes and frequencies of A and B.',
    params: [P('frqint', 'ratio', 0, 1, 0.5, { flag: '-f' }), P('envint', 'ratio', 0, 1, 0.5, { flag: '-e' })] });
  add('specnu subtract', { group: 'Spectral', domain: 'spectral', ports: 2, label: 'Denoise', match: true,
    blurb: 'Learns the noise from B (a stretch of just the noise) and removes it from A.', params: [P('persist', 'ms', 0, 1000, 50), P('noisgain', 'ratio', 1, 40, 2)] });

  // ---- Mix ----
  add('submix crossfade', { label: 'Crossfade', group: 'Combine', ports: 2, match: 'chans', modes: [[1, 'linear'], [2, 'cosine']], mode: 2, blurb: 'Crossfades from A into B between two times.',
    params: [P('begin', 'pos', 0, 64, 0, { flag: '-b' }), P('end', 'pos', 0.25, 64, 4, { flag: '-e' }), P('powfac', 'ratio', 0.12, 8, 1, { flag: '-p', modes: [2] })] });
  add('submix merge', { label: 'Merge', group: 'Combine', ports: 2, match: 'chans', blurb: 'Mixes B into A, B entering after a stagger (in beats).',
    params: [P('stagger', 'pos', 0, 64, 0, { flag: '-s' }), P('skip', 'secs', 0, 60, 0, { flag: '-j' }), P('skew', 'ratio', 0.1, 10, 1, { flag: '-k' })] });

  /* ---------------- Mix ---------------- */
  add('submix balance', { label: 'Balance Mix', group: 'Combine', ports: 2, blurb: 'Mixes A and B. Balance 1 = all A.',
    params: [P('balance', 'ratio', 0, 1, 0.5, { flag: '-k', brk: true })] });

  // the instrument's sound source (rendered by the instrument itself, never a graph node)
  add('synth wave', { label: 'Synth Wave', group: 'Source', ports: 0, internal: true, modes: [[1, 'sine'], [2, 'square'], [3, 'sawtooth'], [4, 'ramp']], mode: 3,
    params: [P('sr', 'int', 16000, 48000, 48000), P('chans', 'int', 1, 4, 1), P('dur', 'secs', 0.01, 60, 1), P('freq', 'hz', 1, 20000, 220, { brk: true }), P('amp', 'gain', 0.001, 1, 0.5, { flag: '-a', brk: true })] });

  const paramsFor = (spec, mode) => spec.params.filter(p => !p.modes || p.modes.includes(mode));

  /* Build the exact CDP command lines a job corresponds to (stage 2 runs them; the UI shows them).
   spec.pre  extra command lines run first (pitch tracking, formant extraction…); tokens {in} {in2} {preflags}
   spec.io   argument order around the params, when a program doesn't use "inputs… output": tokens {in} {in2} {out} {mode}
   p.pre     param belongs to the pre lines ({preflags}) instead of the main program
   p.virtual param feeds Spindle (e.g. texture source pitch) and never reaches the command line */
  function commandLines(job, names = {}) {
    const spec = S[job.key || job.program]; if (!spec) return { lines: [], brks: [] };
    const mode = job.mode ?? spec.mode ?? null;
    const ins = (names.inputs || ['in.wav', 'in2.wav']).slice(0, spec.ports);
    const out = names.output || 'out.wav', brks = [];
    const fmtNum = (p, v) => p.unit === 'int' || p.unit === 'enum' ? String(Math.round(v)) : String(+(+v).toFixed(6));
    const argOf = p => {
      const v = job.params[p.name];
      if (Array.isArray(v)) { const f = `${p.name}.brk`; brks.push({ file: f, text: v.map(([t, x]) => `${(+t).toFixed(6)} ${fmtNum(p, x)}`).join('\n') + '\n' }); return f; }
      return fmtNum(p, v);
    };
    const build = list => {
      const pos = [], flags = [];
      for (const p of list) {
        let v = job.params[p.name]; if (v === undefined || v === null || p.virtual) continue;
        if (p.omit !== undefined && !Array.isArray(v) && typeof v !== 'object' && +v === p.omit) continue;   // CDP's own default: leave the flag off
        const inline = !p.flag || p.inline;
        if (p.unit === 'bool') { if (+v) (inline ? pos : flags).push(p.flag); continue; }
        if (v && typeof v === 'object' && !Array.isArray(v)) { brks.push({ file: v.file, text: v.text }); v = v.file; }   // note lists, pitch fields, event files
        const tok = typeof v === 'string' ? v : argOf(p);
        if (inline) pos.push((p.prefix || '') + tok); else flags.push(p.flag + tok);
      }
      return { pos, flags };
    };
    const all = paramsFor(spec, mode), main = build(all.filter(p => !p.pre)), pre = build(all.filter(p => p.pre));
    const spectral = spec.domain === 'spectral', inTok = spectral ? ins.map(f => f.replace(/\.wav$/, '.ana')) : ins, outTok = spectral ? 'out.ana' : out;
    const sub = t => t.replace('{in}', inTok[0] || '').replace('{in2}', inTok[1] || '').replace('{wav}', ins[0] || '').replace('{wav2}', ins[1] || '')
      .replace('{out}', outTok).replace('{mode}', mode ?? '').replace('{preflags}', [...pre.pos, ...pre.flags].join(' ')).replace(/\s+/g, ' ').trim();
    const head = spec.program + (mode != null && !spec.nomode && !(spec.io || []).includes('{mode}') ? ` ${mode}` : '');
    const io = spec.io ? spec.io.map(sub) : (spec.ports ? [...inTok, outTok] : [outTok]);
    const lines = [];
    if (spectral) ins.forEach((f, i) => lines.push(`pvoc anal 1 ${f} ${inTok[i]}`));
    for (const l of spec.pre || []) lines.push(sub(l));
    lines.push([head, ...io, ...main.pos, ...main.flags].join(' '));
    if (spectral) lines.push(`pvoc synth out.ana ${out}`);
    return { lines, brks };
  }
  root.SpindleSpecs = { specs: S, commandLines, paramsFor };
})(typeof window !== 'undefined' ? window : globalThis);
