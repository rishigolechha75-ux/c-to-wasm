/* Open the Passes tab and step through main. Both functions are
   copied into it, then k * 12 + 7 moves out of the loop. */
int square(int x) { return x * x; }

int work(int n, int k) {
    int total = 0;
    for (int i = 0; i < n; i++) {
        int step = k * 12 + 7;
        if (i % 8 == 0) total += step;
        total += square(i) + step;
    }
    return total;
}

int main(void) {
    printf("%d\n", work(rand() % 1000, rand() % 10));
    return 0;
}
