/* Counts words with a hash table, then sorts them. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct word { char *text; int count; struct word *next; } word;
word *table[64];
int total;

const char *poem =
    "the cat sat on the mat and the dog sat on the cat "
    "and the mat was flat and that was that";

void add(const char *s, int len) {
    unsigned h = 0;
    for (int i = 0; i < len; i++) h = h * 31 + s[i];
    for (word *w = table[h % 64]; w; w = w->next)
        if (!strncmp(w->text, s, len) && !w->text[len]) { w->count++; return; }
    word *w = malloc(sizeof(word));
    w->text = calloc(len + 1, 1);
    memcpy(w->text, s, len);
    w->count = 1;
    w->next = table[h % 64];
    table[h % 64] = w;
    total++;
}

int by_count(const void *a, const void *b) {
    const word *x = *(word **)a, *y = *(word **)b;
    return y->count != x->count ? y->count - x->count : strcmp(x->text, y->text);
}

int main(void) {
    for (const char *p = poem; *p;) {
        int len = 0;
        while (p[len] && p[len] != ' ') len++;
        add(p, len);
        p += len;
        while (*p == ' ') p++;
    }
    word **all = malloc(total * sizeof(word *));
    int n = 0;
    for (int i = 0; i < 64; i++) for (word *w = table[i]; w; w = w->next) all[n++] = w;
    qsort(all, n, sizeof(word *), by_count);
    for (int i = 0; i < n; i++) printf("%-6s %.*s\n", all[i]->text, all[i]->count, "##########");
    return 0;
}
