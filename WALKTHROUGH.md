# How it works

Longer notes on the parts that aren't obvious from the code.

## One function, all the way through

```c
int main(void) {
    int n = getchar(), t = 0;
    for (int i = 0; i < n; i++) t += i;
    return t;
}
```

After `lower.ts`, each variable is a `slot` in memory, and `t += i` is a load, another load, an add
and a store. After `mem2reg` the slots are gone:

```
b0:
  %n = call getchar()
  br b1
b1:                          ; from b0, b2
  %t = phi b0: 0, b2: %t2    ; 0 the first time round, %t2 after that
  %i = phi b0: 0, b2: %i2
  %c = i32.lt_s %i, %n
  br_if %c, b2, b3
b2:
  %t2 = i32.add %t, %i
  %i2 = i32.add %i, 1
  br b1
b3:
  ret %t
```

(Names added for reading. `node src/cli.ts file.c --ir` shows the real thing.)

Every value is now assigned exactly once. That's what makes the rest manageable: if two instructions
do the same thing to the same inputs, they have the same result, and there's no need to ask whether a
variable changed in between.

## Where the phis go (`mem2reg`)

A `phi` is needed wherever two different assignments to a variable can meet. Putting one in every
block would be correct but wasteful. The standard answer uses *dominance*: block A dominates B if
every route to B goes through A. An assignment in A is the only one that matters in blocks A
dominates. It starts competing with others exactly where that stops being true, and those places are
A's *dominance frontier*. So: a phi in the frontier of each block that stores to the variable, then the
frontier of those phis, until nothing new turns up.

A variable only qualifies if nobody takes its address. For the rest, memory is the truth.

## The passes

| Pass | What it does | What could go wrong |
|---|---|---|
| `simplify` | `2 * 3`, `x + 0`, `x * 8` to a shift | `!(a < b)` isn't `a >= b` for NaN, and `x + 0.0` isn't `x` for -0.0 |
| `cfg` | drops branches that always go one way | phi inputs have to follow the edges |
| `gvn` | reuses a calculation already made | only if the first one always runs before the second |
| `inline` | copies a small function into its caller | several `return`s become one phi |
| `select` | small `if`/`else` to a branch-free choice | both sides now run, so neither may trap |
| `licm` | moves unchanging work out of loops | a loop may run zero times, so a division can't move |
| `address` | folds `p + 8` into the load | only for pointer arithmetic, see below |

About that last one: the offset in a WebAssembly load is added without wrapping. If `i` is -1, then
`array_address + i * 4` wraps around to the right place, but folding `array_address` into the offset
would read past the end of memory. C promises that pointer arithmetic stays inside one object, so
`p + 8` is safe to fold and `i * 4 + 1048576` is not. The `noWrap` flag records the difference.

`verify` in `ir.ts` checks that every value is computed before it's used, that phi inputs match the
incoming edges and that types agree. The tests run it after every pass, so a broken pass is named
directly and doesn't show up as a wrong answer three steps later.

## Out of SSA (`codegen.ts`)

WebAssembly has no phi. Each one gets a local variable, and every block that leads to it sets that
local before jumping. Two things to be careful with:

- **The copies happen at once.** For `a, b = b, a`, setting `a` first loses its old value. All the new
  values are pushed onto the stack first and only then stored.
- **Some edges have nowhere to put them.** If a block has two exits and the target has two entrances,
  a copy in either block would also run on some other path. Those edges get a new empty block.

WebAssembly is a stack machine, so `(a + b) * c` needs no locals at all. A value used once, in the same
block, is computed right where it's needed, as long as nothing in between could change the result. A
load can't move past a store.

Everything else needs a local. Two values can share one if they're never needed at the same time, which
is graph colouring: values are nodes, "needed at the same time" is an edge, locals are the colours.

## Getting the loops back

By now a function is a graph of blocks with jumps. WebAssembly only lets you break out of an enclosing
block or go back to the start of an enclosing loop. This follows Norman Ramsey's "Beyond Relooper".
Walk the dominator tree. A block that is jumped back to opens a `loop`. A block with more than one way
in goes just after a `block`, so that jumping to it means breaking out of that `block`. Any other block
is written where its only predecessor ends.

It works for every graph without a jump into the middle of a loop. Without `goto`, C can't make one.

## Memory

```
0          the stack grows down towards 0           1 MiB   globals, strings   heap ->
```

With the stack at the bottom, running out of it goes below zero, which as an unsigned address is
enormous, so the program stops. Were it above the globals it would quietly overwrite them.
The price is that a null pointer doesn't trap. Address 0 is the far end of the stack.

`malloc` keeps small blocks (up to 512 bytes) in a list per size, so freeing one is instant. Larger
ones are sorted by address so that neighbours can be merged. At first everything went into the sorted
list, and a benchmark that frees 16,000 nodes took 42 ms. It now takes under 3.

## Comparing with clang

C leaves many things undefined, and a random program is only useful if it avoids them. The generator
guards every division, shift and array index, and keeps loops short. Signed overflow is undefined too,
so clang is given `-fwrapv` to make it wrap. `-ffp-contract=off` stops it from merging a multiply and an
add into one more precise step.

The generator had a bug of its own. It produced `arr[g % 16] = f()` where `f` changes `g`, and C doesn't
say which happens first. My compiler and clang disagreed, and both were right.

## Questions that come up

**Why SSA and not optimise the syntax tree?** On a tree, "is this value still the same?" has to be
answered again for each optimisation. In SSA it's settled by construction.

**Why not one big pass?** Each pass exposes work for others. Inlining turns arguments into constants,
which lets `simplify` fold a condition, which lets `cfg` delete a branch.

**How is the order chosen?** By hand: clean up, inline, then the main list, with `simplify` and `cfg`
repeated after the passes that create work for them. It isn't proved to be the best order.

**Why is `-O2` hardly faster than `-O1`?** V8 does those optimisations itself when it compiles the
module. Its first job, though, is made much harder if variables are still in memory, and that's what
`-O1` fixes.

**How do function pointers work?** WebAssembly code has no address. Functions go in a table and a
pointer is an index into it. Index 0 is left empty so that calling a null pointer traps.

**How does `printf` get its arguments?** The caller writes them in 8-byte cells on the stack and passes
their address. The host reads the format string to know what each cell holds.

**Why format floating point by hand?** JavaScript's `toFixed` rounds ties up, and C rounds them to even,
so `printf("%.0f", 2.5)` would print 3 and not 2. `host.ts` works out the exact decimal value with big
integers.

**What if the program never ends?** In the playground it runs in a worker. Stop ends the worker.

## Further reading

- Cytron and others, "Efficiently Computing Static Single Assignment Form" (1991): https://doi.org/10.1145/115372.115320
- Cooper, Harvey and Kennedy, "A Simple, Fast Dominance Algorithm" (2001)
- Norman Ramsey, "Beyond Relooper" (2022): https://doi.org/10.1145/3547621
- Yang and others, "Finding and Understanding Bugs in C Compilers", about Csmith (2011): https://doi.org/10.1145/1993498.1993532
- The WebAssembly specification: https://webassembly.github.io/spec/core/

## Things to try

1. In `phiCopies`, store each value straight after computing it. Which test fails first?
2. Add `goto` for forward jumps. What does `verify` say, and does the loop reconstruction cope?
3. Remove stores to memory that is overwritten before anyone reads it.
4. Add a pass that unrolls short loops, and see whether the benchmarks notice.
