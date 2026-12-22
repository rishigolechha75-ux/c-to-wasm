/* A small ray tracer. draw() shows an array of pixels on the page. */
#include <math.h>
#include <stdlib.h>

#define W 480
#define H 320

typedef struct { double x, y, z; } vec;
typedef struct { vec at; double r; vec color; double shine; } ball;

vec add(vec a, vec b) { vec v = { a.x + b.x, a.y + b.y, a.z + b.z }; return v; }
vec scale(vec a, double k) { vec v = { a.x * k, a.y * k, a.z * k }; return v; }
vec sub(vec a, vec b) { return add(a, scale(b, -1)); }
double dot(vec a, vec b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
vec unit(vec a) { return scale(a, 1 / sqrt(dot(a, a))); }

ball balls[] = {
    { { 0, 0, 6 }, 1.2, { 0.85, 0.32, 0.18 }, 0.25 },
    { { -2.3, -0.3, 7 }, 0.9, { 0.16, 0.45, 0.42 }, 0.15 },
    { { 2.1, -0.5, 5 }, 0.7, { 0.92, 0.72, 0.30 }, 0.35 },
    { { 0.6, -0.95, 4 }, 0.25, { 0.93, 0.90, 0.84 }, 0.5 },
};
int count = sizeof(balls) / sizeof(balls[0]);

/* distance to the nearest ball, or 0 if the ray misses them all */
double hit(vec from, vec dir, int *which) {
    double best = 0;
    for (int i = 0; i < count; i++) {
        vec to = sub(balls[i].at, from);
        double along = dot(to, dir), d = balls[i].r * balls[i].r - dot(to, to) + along * along;
        if (d < 0) continue;
        double t = along - sqrt(d);
        if (t > 0.001 && (!best || t < best)) { best = t; *which = i; }
    }
    return best;
}

vec trace(vec from, vec dir, int depth) {
    vec light = { -0.51, 0.74, -0.43 };
    int i = 0;
    double t = hit(from, dir, &i);
    vec at, normal, color;
    double shine;
    if (t) {
        at = add(from, scale(dir, t));
        normal = unit(sub(at, balls[i].at));
        color = balls[i].color; shine = balls[i].shine;
    } else if (dir.y < -0.001) {
        t = (-1.2 - from.y) / dir.y;
        at = add(from, scale(dir, t));
        normal.x = 0; normal.y = 1; normal.z = 0;
        int dark = ((int)floor(at.x) + (int)floor(at.z)) & 1;
        color.x = color.y = color.z = dark ? 0.35 : 0.8; shine = 0.1;
    } else {
        double k = 0.5 * dir.y + 0.5;
        vec sky = { 0.95 - 0.35 * k, 0.93 - 0.18 * k, 0.88 };
        return sky;
    }
    int other;
    double sun = dot(normal, light);
    if (sun < 0 || hit(at, light, &other)) sun = 0;
    vec c = scale(color, 0.25 + 0.75 * sun);
    if (!depth) return c;
    vec bounce = sub(dir, scale(normal, 2 * dot(dir, normal)));
    return add(scale(c, 1 - shine), scale(trace(at, bounce, depth - 1), shine));
}

int byte(double v) { return v <= 0 ? 0 : v >= 1 ? 255 : (int)(sqrt(v) * 255); }

unsigned pixels[W * H];
int main(void) {
    double start = now_ms();
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
        vec sum = { 0 }, eye = { 0 };
        for (int s = 0; s < 4; s++) {
            vec dir = { (x + (s & 1) * 0.5 - W / 2) / H, (H / 2 - y - (s >> 1) * 0.5) / H - 0.05, 1 };
            sum = add(sum, trace(eye, unit(dir), 3));
        }
        sum = scale(sum, 0.25);
        pixels[y * W + x] = 0xff000000u | byte(sum.z) << 16 | byte(sum.y) << 8 | byte(sum.x);
    }
    draw(pixels, W, H);
    printf("%d x %d, 4 rays a pixel, %.0f ms\n", W, H, now_ms() - start);
    return 0;
}
