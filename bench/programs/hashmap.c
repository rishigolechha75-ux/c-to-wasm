typedef struct entry { struct entry *next; int key, count; } entry;
entry *buckets[4096];
void add(int key) {
    unsigned h = (unsigned)key * 2654435769u >> 20;
    for (entry *e = buckets[h]; e; e = e->next) if (e->key == key) { e->count++; return; }
    entry *e = malloc(sizeof(entry)); e->key = key; e->count = 1; e->next = buckets[h]; buckets[h] = e;
}
int kernel(void) {
    unsigned x = 7; int best = 0, keys = 0;
    for (int i = 0; i < 300000; i++) { x = x * 1664525u + 1013904223u; add((int)(x >> 18)); }
    for (int i = 0; i < 4096; i++) for (entry *e = buckets[i], *n; e; e = n) { n = e->next; keys++; if (e->count > best) best = e->count; free(e); }
    memset(buckets, 0, sizeof buckets);
    return best * 100000 + keys;
}
