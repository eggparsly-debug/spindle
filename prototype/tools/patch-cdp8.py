#!/usr/bin/env python3
"""Make CDP8 compile with Emscripten. Run once on a fresh CDP8 checkout:  python3 patch-cdp8.py path/to/CDP8
The only change: musl's fpos_t is an opaque union and CDP's soundfile library does arithmetic on it,
so under __EMSCRIPTEN__ we swap in a plain 64-bit offset with fgetpos/fsetpos shims. Other builds are untouched."""
import sys, pathlib
root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.')
p = root / 'dev/newsfsys/sfsys.c'
raw = p.read_bytes(); nl = b'\r\n' if b'\r\n' in raw else b'\n'; s = raw.decode('latin-1')
if 'cdp_fpos_t' in s: print('already patched'); sys.exit(0)
shim = """#ifdef __EMSCRIPTEN__
/* Spindle WASM build: musl's fpos_t is opaque; CDP does arithmetic on it. Use a plain 64-bit offset. */
typedef long long cdp_fpos_t;
static int cdp_fgetpos(FILE *f, cdp_fpos_t *p) { off_t o = ftello(f); if (o < 0) return -1; *p = (cdp_fpos_t)o; return 0; }
static int cdp_fsetpos(FILE *f, const cdp_fpos_t *p) { return fseeko(f, (off_t)*p, SEEK_SET); }
#define fpos_t cdp_fpos_t
#define fgetpos cdp_fgetpos
#define fsetpos cdp_fsetpos
#endif
""".replace('\n', nl.decode())
anchor = '#ifdef __GLIBC__' + nl.decode() + '#define POS64(x) (x.__pos)'
assert anchor in s, 'anchor not found: CDP8 source has changed'
p.write_bytes(s.replace(anchor, shim + anchor, 1).encode('latin-1')); print('patched', p)
