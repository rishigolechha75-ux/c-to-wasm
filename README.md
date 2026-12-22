# c-to-wasm

A C compiler that produces WebAssembly, and a page where you can type C, run it, and step through
what the optimiser does to it.

![The playground running a ray tracer](docs/playground.jpg)

The parser, the optimiser, the WebAssembly writer and the small C library are all in this
repository. Nothing is borrowed from LLVM or Emscripten. TypeScript and esbuild are only needed for
type checking and for bundling the page.

## Try it

The playground is online at **https://rishigolechha75-ux.github.io/c-to-wasm/**. Everything runs in your
browser, and nothing you type is sent anywhere.

To run it yourself you need Node 22.18 or newer, which runs the TypeScript files directly.

```bash
npm ci
npm run dev        # the playground, at http://localhost:5180
```

Or from the command line:

```bash
node src/cli.ts examples/wordcount.c --run
node src/cli.ts examples/loop.c --ir       # after optimisation
node src/cli.ts examples/loop.c --wat      # WebAssembly text
node src/cli.ts examples/hello.c -o hello.wasm
```

`-O0`, `-O1` and `-O2` choose how hard it works. `-O2` is the default.

## What it does with your code

1. **Read it.** A small preprocessor and a hand-written parser build a syntax tree.
2. **Check the types** and turn the tree into simple steps, grouped into blocks. At this point every
   variable lives in memory.
3. **Move variables out of memory.** Each one becomes a set of values that never change once
   computed (SSA form). Nearly everything after this relies on it.
4. **Optimise.** Work out constants, drop repeated calculations, copy small functions into their
   callers, move work out of loops, and delete what isn't used.
5. **Put the structure back.** WebAssembly has no `goto`, only nested blocks and loops, so the
   blocks have to be turned back into those.
6. **Write the bytes.**

The Passes tab shows step 4 one pass at a time. Here `k * 12 + 7` is moving out of a loop:

![Stepping through the passes](docs/passes.jpg)

## Does it get the right answer?

Everything is checked against `clang`, by running the same program through both and comparing the
output.

Eight C programs in `tests/programs` cover the language feature by feature. Each runs at all three
levels, and again with each optimisation switched off in turn.

Then there's a generator that writes random C programs. In the last run, 10,000 of them, each
compiled at three levels, all matched. It has earned its place twice. The first seven hand-written
programs passed straight away, and then the first batch of random ones broke `-O1` almost every time: a
branch on a 64-bit value was missing a conversion. Much later, one program in 5,000 came out wrong
because a loop straight after a `switch` with only a `default` started counting from a leftover value.
That one is now in the test programs. So "all matched" means there's nothing left that this generator
finds easily, not that there are no bugs.

To find out whether the tests are any good, `tests/mutants.ts` breaks the compiler on purpose in 14
ways, such as confusing `>=` with `>` or moving a division out of the `if` that guards it. The first
time, three of the 14 went unnoticed. I added a test program for those cases and now all 14 are caught.

```bash
npm test                              # 37 tests
node tests/fuzz.ts --count 1000       # needs clang
node tests/mutants.ts
```

## Is it fast?

Ten small benchmarks on an Apple M5, run in Node. The last column is `clang -O2` producing native
code, so it isn't a like-for-like contest, just something to measure against. Times in milliseconds,
smaller is better.

| | `-O0` | `-O2` | native `clang -O2` |
|---|---|---|---|
| fannkuch | 14.56 | 8.01 | 6.54 |
| hashmap | 4.50 | 2.71 | 2.43 |
| life | 25.51 | 12.69 | 5.63 |
| mandelbrot | 15.70 | 5.30 | 5.36 |
| matmul | 6.81 | 1.63 | 1.23 |
| nbody | 8.28 | 3.12 | 2.69 |
| queens | 7.50 | 3.80 | 3.10 |
| quicksort | 16.60 | 9.61 | 8.03 |
| sha256 | 7.24 | 2.74 | 2.22 |
| sieve | 11.42 | 2.83 | 3.10 |

On average `-O2` is 2.4 times as fast as `-O0`, and takes 1.23 times as long as native code. The files
are about a third smaller.

I wouldn't take too much credit for the speed, though. V8 optimises WebAssembly again when it loads
it. Switching off my passes one at a time showed that moving variables out of memory does almost all
the work: without it, programs take 2.2 times as long. Removing repeated calculations is worth about
3%. Leaving out any other single pass changes the average by about 1% or less, because V8 does the
same job itself.

Compiling the SHA-256 program takes about 2 ms.

```bash
npm run bench
```

## What's missing

- `goto`, bit-fields, `long double`, compound literals, and defining your own variadic functions.
  (`printf` and friends work.)
- `main` takes no arguments, and a program is a single file.
- `#if` with an expression, and `#` and `##` in macros. `#ifdef` works.
- `bool` is just another name for `int`, so storing 5 in one gives you 5 and not 1.
- Pointers are 4 bytes, but `long` is 8, as on 64-bit Linux and macOS.
- The library covers the common parts of `stdio`, `stdlib`, `string`, `ctype` and `math`. There are
  no files.
- The random programs use integers, floating point, arrays, structs, loops and calls. They don't use
  much pointer arithmetic or any dynamic memory, so those lean on the hand-written tests.

## Finding your way around

Start with `src/compile.ts`, which is short and calls every stage in order.

| | |
|---|---|
| `src/lexer.ts`, `src/parser.ts` | text to syntax tree |
| `src/lower.ts` | type checking, syntax tree to blocks |
| `src/ir.ts` | the internal form, and a checker the tests run after every pass |
| `src/opt.ts` | the optimisation passes |
| `src/codegen.ts`, `src/encode.ts` | WebAssembly |
| `src/host.ts`, `runtime/libc.c` | the C library: `printf` in TypeScript, `malloc` in C |
| `web/` | the playground |

[WALKTHROUGH.md](WALKTHROUGH.md) explains the harder parts.

MIT licensed.
