# JAMPARY documentation

JAMPARY is a JavaScript multiple-precision arithmetic library. One `Real` API sits in front of five backends. Precision is chosen when you construct a value.

| Doc | Contents |
| --- | --- |
| [Getting started](getting-started.md) | Install, first program, browser usage |
| [Mutation](mutation.md) | Allocating `add`, mutating instance methods, `copy`, `clone` |
| [Fastest code](performance.md) | Backends, hot-loop `out.copy(a).add(b)` and `Real.add(a, b, out)` |
| [Precision](precision.md) | Digit ladder, backend names, parse errors |
| [API](api.md) | `Real`, free ops, optional `jampary/math` |
| [WebGPU](webgpu.md) | How to load a wgsl prelude and call `Real` or the numbered kernels |

Live demos: [https://munrocket.github.io/jampary/test/index.html](https://munrocket.github.io/jampary/test/index.html)
