#define N 256
unsigned char g[2][N][N];
int kernel(void) {
    unsigned x = 3; for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) { x = x * 1103515245u + 12345u; g[0][i][j] = x >> 30 == 0; }
    for (int t = 0; t < 30; t++) {
        for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
            int n = 0;
            for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) if (a || b) n += g[t & 1][(i + a) & (N - 1)][(j + b) & (N - 1)];
            g[~t & 1][i][j] = n == 3 || (n == 2 && g[t & 1][i][j]);
        }
    }
    int live = 0; for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) live += g[0][i][j];
    return live;
}
