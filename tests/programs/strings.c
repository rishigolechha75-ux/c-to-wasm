#include <string.h>
int count_words(const char *s) { int n = 0, in = 0; for (; *s; s++) { if (isspace(*s)) in = 0; else if (!in) { in = 1; n++; } } return n; }
void reverse(char *s) { int i = 0, j = (int)strlen(s) - 1; while (i < j) { char t = s[i]; s[i++] = s[j]; s[j--] = t; } }
int main(void) {
    char a[64], b[64];
    strcpy(a, "The quick brown fox"); strcat(a, " jumps"); strcpy(b, a); reverse(b);
    printf("%s|%s|%d\n", a, b, count_words(a));
    printf("[%5d][%-5d][%05d][%+d][% d][%x][%X][%#x][%o]\n", 42, 42, 42, 42, 42, 255, 255, 255, 8);
    printf("[%10s][%-10s][%.3s][%c][%%]\n", "right", "left", "truncate", 'z');
    printf("[%*d][%.*f][%-*s]\n", 6, 7, 2, 3.14159, 4, "x");
    printf("[%.5d][%8.3d][%ld][%lu]\n", 42, 7, -5l, 5ul);
    char out[40]; int n = sprintf(out, "%d-%s-%c", 7, "seven", '7'); printf("%s %d\n", out, n);
    n = snprintf(out, 6, "%s", "long text"); printf("%s %d\n", out, n);
    printf("%s %s\n", strchr(a, 'q'), strstr(a, "fox")); printf("%d %d\n", strchr(a, '!') == NULL, strncmp("abcd", "abxx", 2));
    printf("%d %ld\n", atoi("  -123abc"), atol("9876543210"));
    for (char *p = a; *p; p++) *p = p == a || p[-1] == ' ' ? toupper(*p) : tolower(*p); puts(a);
    printf("tab\there \"quoted\" \\ \x41 \101 " "joined\n");
    memset(b, '-', 5); b[5] = 0; memmove(b + 1, "ab", 2); puts(b);
    putchar('o'); putchar('k'); putchar('\n');
    int *z = calloc(4, 4); z[3] = 1; z = realloc(z, 400); z[99] = 2; printf("%d %d %d\n", z[0], z[3], z[99]); free(z);
    unsigned h = 5381; for (const char *s = "hash me"; *s; s++) h = h * 33 + *s; printf("%u\n", h);
    return strcmp(a, b) != 0;
}
