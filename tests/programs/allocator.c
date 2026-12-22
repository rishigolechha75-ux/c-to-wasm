/* random malloc/free/realloc traffic with contents checked */
unsigned state = 12345;
unsigned rnd(void) { state ^= state << 13; state ^= state >> 17; state ^= state << 5; return state; }
unsigned char *block[200]; int size[200];
int main(void) {
    int bad = 0; long total = 0;
    for (int step = 0; step < 30000; step++) {
        int i = rnd() % 200;
        for (int k = 0; block[i] && k < size[i]; k++) if (block[i][k] != (unsigned char)(i * 7 + k)) { bad++; break; }
        if (block[i] && rnd() % 3) { free(block[i]); block[i] = NULL; continue; }
        int n = rnd() % (rnd() % 50 ? 200 : 20000);
        block[i] = realloc(block[i], n + 1); size[i] = n; total += n;
        for (int k = 0; k < n; k++) block[i][k] = i * 7 + k;
    }
    printf("%d %ld\n", bad, total);
    return bad != 0;
}
