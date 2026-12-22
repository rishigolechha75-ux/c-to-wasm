double poly(double x) { return ((3.0 * x - 2.0) * x + 0.5) * x - 1.25; }
float half(float f) { return f * 0.5f; }
int main(void) {
    float f = 0.1f; double d = 0.1;
    printf("%.10f %.17f\n", f, d);
    printf("%d %d\n", f == d, f == 0.1f);
    printf("%g %g %g %g\n", 1e10, 1e-5, 123456789.0, 0.0001);
    printf("%e %E %.0e\n", 12345.678, 0.00012, 5.5);
    printf("%.0f %.0f %.0f %.0f\n", 0.5, 1.5, 2.5, -0.5);
    printf("%8.3f|%-8.2f|%08.2f|%+.1f\n", 3.14159, 2.5, -2.5, 7.0);
    printf("%d %d %d\n", (int)3.99, (int)-3.99, (int)1e9);
    printf("%ld %u\n", (long)1e18, (unsigned)3e9);
    printf("%f %f\n", (double)4000000000u, (float)16777217);
    printf("%f %f\n", (double)(1ul << 63), (double)-5l);
    for (int i = -3; i <= 3; i++) printf("%.6f ", poly(i * 0.75));
    printf("\n%.9g\n", half(3.3f) + half(1.1f));
    double nan = 0.0 / (d - d), inf = 1.0 / (d - d);
    printf("%d %d %d %d\n", nan == nan, nan != nan, nan < 1.0, !(nan < 1.0));
    printf("%f %f\n", inf, -inf);
    printf("%d %d\n", -0.0 == 0.0, 1.0 / -0.0 < 0);
    printf("%.12f %.12f %.12f\n", sqrt(2.0), floor(-1.5), ceil(-1.5));
    printf("%.6f %.6f %.6f\n", fabs(-3.5), pow(2.0, 0.5), fmod(7.5, 2.0));
    double sum = 0; for (int i = 1; i <= 1000; i++) sum += 1.0 / i; printf("%.15g\n", sum);
    f = 1; for (int i = 0; i < 30; i++) f /= 3; printf("%g\n", f);
    if (d) printf("yes\n"); if (!(d - d)) printf("zero\n");
    f += 1; f++; d--; printf("%f %f\n", f, d);
    return 0;
}
