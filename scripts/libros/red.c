// Red que lee las 64 casillas de un diagrama (modelos de @scoriiu/fenshot, MIT), escrita a mano para no cargar
// onnxruntime (14,8 MB). conv 1->32, conv 32->64, conv 64->64 (3x3, relu, maxpool 2), densa 1024->256->13, softmax.
// Datos en orden alto x ancho x canal. Compilar: scripts/libros/compilar.sh
#include <wasm_simd128.h>
#define EXP(n) __attribute__((export_name(#n)))
#define TILES 64
static float W[2][330000] __attribute__((aligned(16)));   // pesos ya reordenados por JS
static float IN[TILES * 1024] __attribute__((aligned(16)));
static float OUT[TILES * 13] __attribute__((aligned(16)));
static float a0[32*32*32] __attribute__((aligned(16))), p0[16*16*32] __attribute__((aligned(16)));
static float a1[16*16*64] __attribute__((aligned(16))), p1[8*8*64] __attribute__((aligned(16)));
static float a2[8*8*64] __attribute__((aligned(16))), p2[4*4*64] __attribute__((aligned(16)));
static float h[256] __attribute__((aligned(16)));
EXP(pesos) float *pesos(int m) { return W[m]; }
EXP(entrada) float *entrada(void) { return IN; }
EXP(salida) float *salida(void) { return OUT; }

// w: [ky][kx][in][out], b: [out]. Se salta las entradas en cero, que tras relu son muchas.
static void conv(const float *in, int n, int ci, int co, const float *w, const float *b, float *out) {
  const int q = co / 4;
  for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) {
    v128_t acc[16];
    for (int i = 0; i < q; i++) acc[i] = wasm_v128_load(b + i * 4);
    for (int ky = 0; ky < 3; ky++) {
      int yy = y + ky - 1; if (yy < 0 || yy >= n) continue;
      for (int kx = 0; kx < 3; kx++) {
        int xx = x + kx - 1; if (xx < 0 || xx >= n) continue;
        const float *s = in + (yy * n + xx) * ci, *k = w + (ky * 3 + kx) * ci * co;
        for (int c = 0; c < ci; c++, k += co) {
          if (s[c] == 0.0f) continue;
          v128_t v = wasm_f32x4_splat(s[c]);
          for (int i = 0; i < q; i++) acc[i] = wasm_f32x4_add(acc[i], wasm_f32x4_mul(v, wasm_v128_load(k + i * 4)));
        }
      }
    }
    float *o = out + (y * n + x) * co;
    for (int i = 0; i < q; i++) wasm_v128_store(o + i * 4, wasm_f32x4_pmax(wasm_f32x4_splat(0), acc[i]));
  }
}
static void pool(const float *in, int n, int c, float *out) {
  for (int y = 0; y < n / 2; y++) for (int x = 0; x < n / 2; x++) {
    const float *a = in + (2 * y * n + 2 * x) * c, *b = a + n * c; float *o = out + (y * (n / 2) + x) * c;
    for (int i = 0; i < c; i += 4) wasm_v128_store(o + i, wasm_f32x4_max(
      wasm_f32x4_max(wasm_v128_load(a + i), wasm_v128_load(a + c + i)), wasm_f32x4_max(wasm_v128_load(b + i), wasm_v128_load(b + c + i))));
  }
}
// w: [in][out], out múltiplo de 4
static void densa(const float *in, int ni, int no, const float *w, const float *b, float *out) {
  for (int i = 0; i < no; i++) out[i] = b[i];
  for (int j = 0; j < ni; j++) {
    if (in[j] == 0.0f) continue;
    v128_t v = wasm_f32x4_splat(in[j]); const float *k = w + j * no;
    for (int i = 0; i < no; i += 4) wasm_v128_store(out + i, wasm_f32x4_add(wasm_v128_load(out + i), wasm_f32x4_mul(v, wasm_v128_load(k + i))));
  }
}
// Deja en OUT los valores previos al softmax (JS lo aplica: aquí no hay exp).
EXP(leer) void leer(int m) {
  const float *w1 = W[m], *b1 = w1 + 9*32, *w2 = b1 + 32, *b2 = w2 + 9*32*64, *w3 = b2 + 64, *b3 = w3 + 9*64*64,
              *f1 = b3 + 64, *g1 = f1 + 1024*256, *f2 = g1 + 256, *g2 = f2 + 256*16;
  float r[16] __attribute__((aligned(16)));
  for (int t = 0; t < TILES; t++) {
    conv(IN + t * 1024, 32, 1, 32, w1, b1, a0); pool(a0, 32, 32, p0);
    conv(p0, 16, 32, 64, w2, b2, a1); pool(a1, 16, 64, p1);
    conv(p1, 8, 64, 64, w3, b3, a2); pool(a2, 8, 64, p2);
    densa(p2, 1024, 256, f1, g1, h);
    for (int i = 0; i < 256; i++) if (h[i] < 0) h[i] = 0;
    densa(h, 256, 16, f2, g2, r);
    for (int i = 0; i < 13; i++) OUT[t * 13 + i] = r[i];
  }
}
