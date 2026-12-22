/* Conway's Game of Life, drawn as it runs. Press Stop whenever you like. */
#define N 160
#define SCALE 3

unsigned char cells[2][N][N];
unsigned pixels[N * SCALE * N * SCALE];

int around(int now, int y, int x) {
    int n = 0;
    for (int dy = -1; dy <= 1; dy++)
        for (int dx = -1; dx <= 1; dx++)
            if (dx || dy) n += cells[now][(y + dy + N) % N][(x + dx + N) % N];
    return n;
}

void show(int now) {
    for (int y = 0; y < N * SCALE; y++)
        for (int x = 0; x < N * SCALE; x++)
            pixels[y * N * SCALE + x] = cells[now][y / SCALE][x / SCALE] ? 0xff2c4fb8u : 0xffe4eef4u;
    draw(pixels, N * SCALE, N * SCALE);
}

int main(void) {
    srand(7);
    for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) cells[0][y][x] = rand() % 4 == 0;
    for (int t = 0; t < 600; t++) {
        int now = t & 1, next = !now;
        double start = now_ms();
        for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) {
            int n = around(now, y, x);
            cells[next][y][x] = n == 3 || (n == 2 && cells[now][y][x]);
        }
        show(next);
        while (now_ms() - start < 40) ; /* about 25 frames a second */
    }
    return 0;
}
