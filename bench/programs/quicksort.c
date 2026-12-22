#define N 200000
int v[N];
void sort(int lo, int hi) {
    while (lo < hi) {
        int pivot = v[(lo + hi) / 2], i = lo, j = hi;
        while (i <= j) { while (v[i] < pivot) i++; while (v[j] > pivot) j--; if (i <= j) { int t = v[i]; v[i++] = v[j]; v[j--] = t; } }
        if (j - lo < hi - i) { sort(lo, j); lo = i; } else { sort(i, hi); hi = j; }
    }
}
int kernel(void) {
    unsigned x = 1; for (int i = 0; i < N; i++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; v[i] = (int)(x >> 1); }
    sort(0, N - 1);
    for (int i = 1; i < N; i++) if (v[i - 1] > v[i]) return -1;
    return v[N / 2];
}
