typedef struct { double x, y, z, vx, vy, vz, m; } body;
body b[5];
void setup(void) {
    double p[5][7] = { { 0, 0, 0, 0, 0, 0, 39.478 }, { 4.84, -1.16, -0.10, 0.606, 2.81, -0.02, 0.0377 }, { 8.34, 4.12, -0.40, -1.01, 1.82, 0.008, 0.0113 },
        { 12.89, -15.11, -0.22, 1.08, 0.868, -0.01, 0.0017 }, { 15.37, -25.9, 0.179, 0.979, 0.594, -0.034, 0.002 } };
    for (int i = 0; i < 5; i++) { b[i].x = p[i][0]; b[i].y = p[i][1]; b[i].z = p[i][2]; b[i].vx = p[i][3]; b[i].vy = p[i][4]; b[i].vz = p[i][5]; b[i].m = p[i][6]; }
}
int kernel(void) {
    setup();
    for (int s = 0; s < 100000; s++) {
        for (int i = 0; i < 5; i++) for (int j = i + 1; j < 5; j++) {
            double dx = b[i].x - b[j].x, dy = b[i].y - b[j].y, dz = b[i].z - b[j].z;
            double d2 = dx * dx + dy * dy + dz * dz, mag = 0.001 / (d2 * sqrt(d2));
            b[i].vx -= dx * b[j].m * mag; b[i].vy -= dy * b[j].m * mag; b[i].vz -= dz * b[j].m * mag;
            b[j].vx += dx * b[i].m * mag; b[j].vy += dy * b[i].m * mag; b[j].vz += dz * b[i].m * mag;
        }
        for (int i = 0; i < 5; i++) { b[i].x += 0.001 * b[i].vx; b[i].y += 0.001 * b[i].vy; b[i].z += 0.001 * b[i].vz; }
    }
    return (int)(b[1].x * 1e6);
}
