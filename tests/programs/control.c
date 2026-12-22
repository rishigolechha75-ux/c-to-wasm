#define LIMIT 10
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define TWICE(x) (MAX(x, 0) + MAX(x, 0))
enum color { RED, GREEN = 5, BLUE };
int classify(int n) {
    switch (n) {
        case 0: return 100;
        case 1: case 2: n += 10;
        case 3: n += 100; break;
        case RED + 7: return -7;
        default: n = -1; break;
        case 1000000: n = 5;
    }
    return n;
}
int sparse(long v) { switch (v) { case 1l << 40: return 1; case -5: return 2; default: return 3; } }
int collatz(int n) { int s = 0; while (n != 1) { n = n % 2 ? 3 * n + 1 : n / 2; s++; if (s > 1000) break; } return s; }
int nested(int n) {
    int total = 0;
    for (int i = 0; i < n; i++) {
        if (i == 3) continue;
        for (int j = 0; ; j++) {
            if (j == i) break;
            if ((i + j) % 3 == 0) continue;
            switch (j % 4) { case 0: total += 1; break; case 1: total += 2; continue; case 2: total += 0; }
            total += i * j;
        }
        do { total++; if (total % 7 == 0) break; } while (total % 5);
    }
    return total;
}
int is_even(int n);
int is_odd(int n) { return n == 0 ? 0 : is_even(n - 1); }
int is_even(int n) { return n == 0 ? 1 : is_odd(n - 1); }
int ack(int m, int n) { return !m ? n + 1 : !n ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1)); }
void swap_loop(void) { int a = 1, b = 2, c = 3; for (int i = 0; i < 7; i++) { int t = a; a = b; b = c; c = t; } printf("%d%d%d\n", a, b, c); }
int main(void) {
    for (int i = -1; i < 9; i++) printf("%d ", classify(i)); printf("%d\n", classify(1000000));
    printf("%d%d%d\n", sparse(1l << 40), sparse(-5), sparse(0));
    printf("%d %d\n", collatz(27), collatz(97));
    printf("%d\n", nested(LIMIT + 5));
    printf("%d %d %d\n", GREEN, BLUE, TWICE(4));
    printf("%d %d\n", is_even(101), is_odd(7));
    printf("%d\n", ack(2, 5));
    swap_loop();
#ifdef LIMIT
    printf("on\n");
#else
    printf("off\n");
#endif
    { int x = 1; { int x = 2; printf("%d", x); } printf("%d\n", x); }
    int n = 0; for (;;) { if (++n > 5 && n % 2 == 0 || n == 100) break; } printf("%d\n", n);
    if (n > 3) if (n > 100) printf("a\n"); else printf("b\n");
    int i = 10; while (i --> 7) printf("%d", i); printf("\n");
    exit(n);
}
