/* The part of the C library that is written in C and compiled along with every program.
   Functions a program does not use are dropped. */
typedef unsigned long size_t;
typedef long ptrdiff_t;
typedef signed char int8_t;
typedef unsigned char uint8_t;
typedef short int16_t;
typedef unsigned short uint16_t;
typedef int int32_t;
typedef unsigned int uint32_t;
typedef long int64_t;
typedef unsigned long uint64_t;

/* Provided by the host (src/host.ts). */
int printf(const char *fmt, ...);
int sprintf(char *out, const char *fmt, ...);
int snprintf(char *out, size_t size, const char *fmt, ...);
int putchar(int c);
int puts(const char *s);
int getchar(void);
void exit(int code);
void abort(void);
double sin(double x);
double cos(double x);
double tan(double x);
double atan(double x);
double atan2(double y, double x);
double exp(double x);
double log(double x);
double pow(double x, double y);
double fmod(double x, double y);
double now_ms(void);
void draw(const unsigned int *pixels, int width, int height);

/* Compiled to single instructions. */
double sqrt(double x);
double fabs(double x);
double floor(double x);
double ceil(double x);
double trunc(double x);
void *memcpy(void *to, const void *from, size_t n);
void *memmove(void *to, const void *from, size_t n);
void *memset(void *p, int c, size_t n);
int __memory_size(void);
int __memory_grow(int pages);
int __heap_base(void);

/* Two allocators in one. Small blocks go back to a list for their exact size, which takes constant
   time but never merges them. Large blocks use first fit on a list sorted by address, so that
   neighbours can be merged. */
struct __block { unsigned int size; struct __block *next; long pad; };
static struct __block *__free_list;
static struct __block *__small[33]; /* blocks of 16 * index bytes, header included */
static unsigned int __heap_end;

static int __more(unsigned int bytes) {
    if (!__heap_end) __heap_end = (unsigned int)__heap_base();
    unsigned int limit = (unsigned int)__memory_size() * 65536u;
    if (bytes > 0x7fffffffu) return 0;
    if (__heap_end + bytes > limit) {
        unsigned int need = (__heap_end + bytes - limit + 65535u) / 65536u;
        unsigned int extra = limit / 65536u / 2u; /* grow by half again, to keep growth rare */
        if (extra < need) extra = need;
        if (__memory_grow((int)extra) < 0 && __memory_grow((int)need) < 0) return 0;
    }
    return 1;
}

void free(void *p) {
    if (!p) return;
    struct __block *b = (struct __block *)p - 1, *prev = 0, *at = __free_list;
    if (b->size <= 512u) { b->next = __small[b->size / 16u]; __small[b->size / 16u] = b; return; }
    while (at && at < b) { prev = at; at = at->next; }
    b->next = at;
    if (prev) prev->next = b; else __free_list = b;
    if (at && (char *)b + b->size == (char *)at) { b->size += at->size; b->next = at->next; }
    if (prev && (char *)prev + prev->size == (char *)b) { prev->size += b->size; prev->next = b->next; }
}

void *malloc(size_t n) {
    if (n > 0x40000000ul) return 0;
    unsigned int size = ((unsigned int)n + 31u) & ~15u; /* 16-byte header, 16-byte alignment */
    struct __block *prev = 0, *b;
    if (size <= 512u && (b = __small[size / 16u])) { __small[size / 16u] = b->next; return b + 1; }
    b = __free_list;
    while (b && b->size < size) { prev = b; b = b->next; }
    if (b) {
        struct __block *rest = b->next;
        if (b->size >= size + 528u) { /* the remainder must still count as large */
            rest = (struct __block *)((char *)b + size);
            rest->size = b->size - size;
            rest->next = b->next;
            b->size = size;
        }
        if (prev) prev->next = rest; else __free_list = rest;
        return b + 1;
    }
    if (!__more(size)) return 0;
    b = (struct __block *)__heap_end;
    __heap_end += size;
    b->size = size;
    return b + 1;
}

void *calloc(size_t count, size_t size) {
    if (size && count > 0x40000000ul / size) return 0;
    void *p = malloc(count * size);
    if (p) memset(p, 0, count * size);
    return p;
}

void *realloc(void *p, size_t n) {
    if (!p) return malloc(n);
    size_t old = ((struct __block *)p - 1)->size - 16u;
    if (n <= old) return p;
    void *q = malloc(n);
    if (!q) return 0;
    memcpy(q, p, old);
    free(p);
    return q;
}

size_t strlen(const char *s) { const char *p = s; while (*p) p++; return p - s; }
int strcmp(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return (unsigned char)*a - (unsigned char)*b;
}
int strncmp(const char *a, const char *b, size_t n) {
    for (; n; n--, a++, b++) if (*a != *b || !*a) return (unsigned char)*a - (unsigned char)*b;
    return 0;
}
char *strcpy(char *to, const char *from) { char *p = to; while ((*p++ = *from++)) ; return to; }
char *strncpy(char *to, const char *from, size_t n) {
    char *p = to;
    for (; n && *from; n--) *p++ = *from++;
    for (; n; n--) *p++ = 0;
    return to;
}
char *strcat(char *to, const char *from) { strcpy(to + strlen(to), from); return to; }
char *strchr(const char *s, int c) {
    for (;; s++) { if (*s == (char)c) return (char *)s; if (!*s) return 0; }
}
char *strrchr(const char *s, int c) {
    char *found = 0;
    for (;; s++) { if (*s == (char)c) found = (char *)s; if (!*s) return found; }
}
char *strstr(const char *s, const char *what) {
    size_t n = strlen(what);
    for (; ; s++) { if (!strncmp(s, what, n)) return (char *)s; if (!*s) return 0; }
}
int memcmp(const void *a, const void *b, size_t n) {
    const unsigned char *x = a, *y = b;
    for (; n; n--, x++, y++) if (*x != *y) return *x - *y;
    return 0;
}

int abs(int x) { return x < 0 ? -x : x; }
long labs(long x) { return x < 0 ? -x : x; }
int isdigit(int c) { return c >= '0' && c <= '9'; }
int isupper(int c) { return c >= 'A' && c <= 'Z'; }
int islower(int c) { return c >= 'a' && c <= 'z'; }
int isalpha(int c) { return isupper(c) || islower(c); }
int isalnum(int c) { return isalpha(c) || isdigit(c); }
int isspace(int c) { return c == ' ' || (c >= 9 && c <= 13); }
int toupper(int c) { return islower(c) ? c - 32 : c; }
int tolower(int c) { return isupper(c) ? c + 32 : c; }
long atol(const char *s) {
    while (isspace(*s)) s++;
    int neg = *s == '-';
    if (*s == '-' || *s == '+') s++;
    long v = 0;
    while (isdigit(*s)) v = v * 10 + (*s++ - '0');
    return neg ? -v : v;
}
int atoi(const char *s) { return (int)atol(s); }

static unsigned int __seed = 1u;
void srand(unsigned int seed) { __seed = seed; }
int rand(void) { __seed = __seed * 1103515245u + 12345u; return (int)((__seed >> 1) & 0x7fffffffu); }

/* Heapsort: no extra memory and no quadratic worst case. */
static void __swap(char *a, char *b, int size) { for (; size; size--) { char t = *a; *a++ = *b; *b++ = t; } }
static void __sift(char *base, int root, int n, int size, int (*cmp)(const void *, const void *)) {
    for (;;) {
        int kid = 2 * root + 1;
        if (kid >= n) return;
        if (kid + 1 < n && cmp(base + kid * size, base + (kid + 1) * size) < 0) kid++;
        if (cmp(base + root * size, base + kid * size) >= 0) return;
        __swap(base + root * size, base + kid * size, size);
        root = kid;
    }
}
void qsort(void *base, size_t count, size_t size, int (*cmp)(const void *, const void *)) {
    char *b = base;
    int n = (int)count, s = (int)size;
    for (int i = n / 2 - 1; i >= 0; i--) __sift(b, i, n, s, cmp);
    for (int i = n - 1; i > 0; i--) { __swap(b, b + i * s, s); __sift(b, 0, i, s, cmp); }
}
