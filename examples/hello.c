#include <stdio.h>
int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
int main(void) {
    char *p = malloc(20);
    strcpy(p, "abc");
    printf("hello %s %d %5.2f %ld %g\n", p, fib(20), 3.14159, 1l << 40, 0.1);
    free(p);
    return 0;
}
