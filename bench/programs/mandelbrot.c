int kernel(void) {
    int total = 0;
    for (int y = 0; y < 200; y++) for (int x = 0; x < 300; x++) {
        double cr = x / 100.0 - 2.0, ci = y / 100.0 - 1.0, zr = 0, zi = 0;
        int n = 0;
        while (n < 200 && zr * zr + zi * zi < 4.0) { double t = zr * zr - zi * zi + cr; zi = 2 * zr * zi + ci; zr = t; n++; }
        total += n;
    }
    return total;
}
