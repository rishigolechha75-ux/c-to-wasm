typedef struct node { int key; struct node *left, *right; } node;
typedef struct { char tag; short s; long l; char tail; } mixed;
typedef struct { double x, y; } vec;
typedef struct { vec at; int n[3]; char name[8]; } thing;
union pun { unsigned int u; float f; unsigned char b[4]; };
static int counter;
int grid[4][5];
const char *words[] = { "zero", "one", "two" };
thing table[2] = { { { 1.5, 2.5 }, { 1, 2, 3 }, "ab" }, { .n = { [1] = 7 }, .name = "xyz" } };
int *into = &grid[1][2];
int nums[] = { 1, 2, 3, [6] = 9, 10 };
node *insert(node *t, int k) {
    if (!t) { t = malloc(sizeof(node)); t->key = k; t->left = t->right = NULL; counter++; return t; }
    if (k < t->key) t->left = insert(t->left, k); else if (k > t->key) t->right = insert(t->right, k);
    return t;
}
void walk(node *t, void (*visit)(int)) { if (t) { walk(t->left, visit); visit(t->key); walk(t->right, visit); } }
void show(int k) { printf("%d ", k); }
vec add(vec a, vec b) { a.x += b.x; a.y += b.y; return a; }
thing make(int n) { thing t = { { n, n * 2 }, { n, n + 1 }, "m" }; t.n[2] = n * n; return t; }
int twice(int (*f)(int), int x) { return f(f(x)); }
int inc(int x) { return x + 1; }
int sq(int x) { return x * x; }
int cmp(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
int next(void) { static int n = 10; return n++; }
void swap(int *a, int *b) { int t = *a; *a = *b; *b = t; }
int nwords = sizeof words / sizeof *words, odd = (sizeof(int) * 7 + 3) / 2 - 1;
double ratio = 7 / 2 + 7 / 2.0;
int main(void) {
    printf("%d %d %g\n", nwords, odd, ratio);
    node *root = NULL; int keys[] = { 50, 20, 70, 20, 10, 60, 90, 55 };
    for (int i = 0; i < (int)(sizeof keys / sizeof keys[0]); i++) root = insert(root, keys[i]);
    walk(root, show); printf("%d\n", counter);
    printf("%lu %lu %lu %lu\n", sizeof(mixed), sizeof(vec), sizeof(thing), sizeof(union pun));
    vec v = { 1, 2 }, w = add(v, add(v, v)); printf("%g %g %g\n", w.x, w.y, v.x);
    thing t = make(4), u = t; u.n[0] = 99; u.name[0] = 'Q';
    printf("%g %d %d %d %s %d %s\n", t.at.y, t.n[0], t.n[1], t.n[2], t.name, u.n[0], u.name);
    printf("%d %s %d %d %s\n", table[0].n[2], table[0].name, table[1].n[0], table[1].n[1], table[1].name);
    *into = 5; into[1] = 6; *(*(grid + 1) + 4) = 7;
    for (int i = 0; i < 4; i++) for (int j = 0; j < 5; j++) printf("%d%s", grid[i][j], j == 4 ? "\n" : " ");
    int (*ops[2])(int) = { inc, sq }; printf("%d %d %d\n", twice(ops[0], 5), twice(ops[1], 3), (*ops[1])(9));
    union pun p; p.f = 1.0f; printf("%x %d\n", p.u, p.b[3]);
    qsort(keys, 8, sizeof(int), cmp); for (int i = 0; i < 8; i++) printf("%d ", keys[i]); printf("\n");
    next(); next(); printf("%d\n", next());
    int a = 1, b = 2; swap(&a, &b); printf("%d %d\n", a, b);
    int *q = keys + 7; printf("%ld %d %d\n", (long)(q - keys), *--q, q > keys);
    for (int i = 0; i < 8; i++) printf("%d ", nums[i]); printf("%lu\n", sizeof nums / sizeof(int));
    char buf[32] = "hey"; char *s = buf; while (*s) s++; *s++ = '!'; *s = 0; printf("%s %lu %s\n", buf, strlen(buf), words[2]);
    int **pp; int *arr[3]; for (int i = 0; i < 3; i++) { arr[i] = malloc(12); arr[i][i] = i * 11; } pp = arr; printf("%d %d\n", pp[2][2], *pp[0]);
    printf("%d %d\n", strcmp("abc", "abd") < 0, memcmp("abc", "abc", 3));
    vec *vp = &t.at; vp->x = 8; (*vp).y = 9; printf("%g %g\n", t.at.x, t.at.y);
    printf("%g\n", make(3).at.y);
    vec pick = a > b ? v : w; printf("%g\n", pick.x);
    char hidden[4] = { 1 }; printf("%d%d\n", hidden[0], hidden[3]);
    return 0;
}
