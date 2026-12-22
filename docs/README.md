# JAMPARY documentation

JAMPARY is a JavaScript multiple-precision arithmetic library. One API sits in front of five backends and picks a tier from the digit budget.

| Doc | Contents |
| --- | --- |
| [Getting started](getting-started.md) | Install, first program, browser usage |
| [Mutation](mutation.md) | Instance methods, free functions, kernels, `clone` |
| [Fastest code](performance.md) | Backends, mutating loops, kernels as reverse Polish notation, `csqrAdd` |
| [Precision](precision.md) | Modes, digit budgets, rounding, parse errors |
| [API](api.md) | Unified functions, handles, backend classes |
| [WebGPU](webgpu.md) | How to load a wgsl prelude and call `Real` or the numbered kernels |

Live demos: [https://munrocket.github.io/jampary/test/index.html](https://munrocket.github.io/jampary/test/index.html)
