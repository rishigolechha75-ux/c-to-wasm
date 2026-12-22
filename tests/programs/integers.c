/* widths, signedness, conversions, shifts and wraparound */
int side = 0;
int bump(int v) { side = side * 3 + v; return v; }
int main(void) {
    char c = 200; unsigned char uc = 200; short s = 70000; unsigned short us = 70000;
    printf("%d %d %d %d\n", c, uc, s, us);
    printf("%d %d\n", c == uc, (unsigned char)c == uc);
    unsigned int u = 4000000000u; int i = u; long l = u, l2 = i;
    printf("%u %d %ld %ld\n", u, i, l, l2);
    printf("%d %d %d\n", -1 < 1u, -1 < 1, (short)-1 < (unsigned short)1);
    printf("%d %d %d %d\n", -7 / 2, -7 % 2, 7 / -2, 7 % -2);
    printf("%u %u\n", 0u - 7u / 2u, (0u - 7u) % 10u);
    printf("%ld %lu\n", -9223372036854775807l - 1l, 18446744073709551615ul);
    printf("%d %d %u\n", -16 >> 2, 1 << 30, 0xF0000000u >> 28);
    printf("%ld %ld\n", 1l << 40, (long)(1 << 10) << 30);
    unsigned long h = 14695981039346656037ul;
    for (int k = 0; k < 20; k++) { h ^= (unsigned long)k; h *= 1099511628211ul; }
    printf("%lx\n", h);
    for (int k = 0; k < 300; k += 37) { c = k; c++; uc = k; uc--; s = k * 1000; s *= 3; printf("%d %d %d,", c, uc, s); }
    printf("\n");
    c = 127; c++; printf("%d ", c); uc = 0; uc--; printf("%d ", uc); s = 32767; ++s; printf("%d\n", s);
    int a = 5; a += a++ * 0 + 2; printf("%d\n", a);
    printf("%d %d %d\n", !5, !!5, ~5);
    int r = bump(0) && bump(1); r = r * 2 + (bump(2) || bump(3)); r = r * 2 + (bump(1) ? bump(4) : bump(5));
    printf("%d %d\n", r, side);
    printf("%d\n", (1, 2, 3));
    printf("%lu %lu %lu %lu\n", sizeof(char), sizeof(short), sizeof(int), sizeof(long));
    printf("%lu %lu\n", sizeof 'a' * 0 + sizeof(1 + 1l), sizeof(c + c));
    long big = 0x123456789abcdefl; printf("%d %d %d\n", (int)big, (short)big, (char)big);
    unsigned long ub = big; printf("%lu %lu\n", ub / 1000, ub % 1000);
    a = 0x7fffffff; a = a + 1; printf("%d\n", a);
    a ^= 0xff; a |= 3; a &= ~1; a <<= 2; a >>= 1; a -= 7; a /= 3; a %= 1000; a *= -2; printf("%d\n", a);
    return 42;
}
