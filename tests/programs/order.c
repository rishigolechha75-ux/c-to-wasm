/* cases that random programs rarely reach: equal operands, guarded traps, and calls used in another order */
int same(int a, int b) { return !(a < b) + 2 * !(a <= b) + 4 * !(a > b) + 8 * !(a >= b) + 16 * !(a == b) + 32 * !(a != b); }
int same_u(unsigned a, unsigned long b) { return !(a < b) + 2 * !(a <= b) + 4 * !(a > b) + 8 * !(a >= b); }
int same_f(double a, double b) { return !(a < b) + 2 * !(a <= b) + 4 * !(a > b) + 8 * !(a >= b); }
int average(const int *v, int n, int by) {
    int t = 0;
    for (int i = 0; i < n; i++) if (by != 0) t += v[i] + 1000 / by; else t -= v[i];
    return t;
}
long guarded(long x, long y, int n) { long t = 0; for (int i = 0; i < n; i++) t += y && i ? x % y : i; return t; }
int only_default(int n) { /* found by a random program: the loop counter started from a leftover value */
    int t = 0;
    n = n * 3 + 1;
    switch (n & 7) { default: for (int i = 0; i < 5; i++) t += i + 1; }
    return t;
}
int main(void) {
    printf("%d %d\n", only_default(rand() * 0 + 1), only_default(rand() * 0 + 2));
    printf("%d %d %d\n", same(3, 3), same(2, 3), same(3, 2));
    printf("%d %d %d\n", same_u(3, 3), same_u(2, 3), same_u(3, 2));
    printf("%d %d %d\n", same_f(3, 3), same_f(2, 3), same_f(0.0 / (3 - same(1, 1) * 0 - 3), 2));
    int v[] = { 1, 2, 3, 4 };
    printf("%d %d %d\n", average(v, 4, 7), average(v, 4, 0), average(v, 0, 0));
    printf("%ld %ld\n", guarded(17, 5, 6), guarded(17, 0, 6));
    int a = putchar('a'); int b = putchar('b'); int c = putchar('c');
    printf(" %d %d %d\n", c, b, a);
    int x = v[0]; v[0] = 9; printf("%d %d\n", x, v[0]);
    int first = rand() * 0 + putchar('1'), second = putchar('2'); printf(" %d\n", second - first);
    return 0;
}
