#define N 2000000
char composite[N];
int kernel(void) {
    int n = 0;
    memset(composite, 0, N);
    for (int i = 2; i < N; i++) {
        if (composite[i]) continue;
        n++;
        for (long j = (long)i * i; j < N; j += i) composite[j] = 1;
    }
    return n;
}
