#define N 160
double a[N][N], b[N][N], c[N][N];
int kernel(void) {
    for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) { a[i][j] = i * 0.5 + j; b[i][j] = i - j * 0.25; }
    for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
        double t = 0;
        for (int k = 0; k < N; k++) t += a[i][k] * b[k][j];
        c[i][j] = t;
    }
    return (int)c[N / 2][N / 3];
}
