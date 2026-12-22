int place(unsigned row, unsigned left, unsigned right, unsigned all) {
    if (row == all) return 1;
    int n = 0;
    for (unsigned free = all & ~(row | left | right); free;) { unsigned bit = free & (0u - free); free ^= bit; n += place(row | bit, (left | bit) << 1, (right | bit) >> 1, all); }
    return n;
}
int kernel(void) { return place(0, 0, 0, (1u << 12) - 1); }
