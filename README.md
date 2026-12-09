## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

(Modern arbitrary-precision arithmetic library using floating-point expansions.)


### Disclamer
It was nice try, but BigDecimal based on BigInt is faster
https://github.com/Yaffle/BigDecimal

### Benchmark in Chrome 67+
<img src="https://i.imgur.com/YT0M7kl.png" width="400"/>

### Benchmark in Safari 26+
<img src="https://i.imgur.com/h9ndS3c.png" width="400"/>

[online benchmark](https://munrocket.github.io/jampary/test/benchmark.html)

### 2do
- [x] mvp
- [x] mandel test
- [x] fix mul/div

### 

### References
1. Mioara Joldes, Olivier Marty, Jean-Michel Muller, Valentina Popescu,
  *Arithmetic algorithms for extended precision using floating-point expansions*, 2015.
  [[pdf](https://hal.archives-ouvertes.fr/hal-01111551v2/document)]
2. J.-M. Muller, Valentina Popescu, Ping Tak Peter Tang
  *A new multiplication algorithm for extended precision using floating-point expansions*, 2016.
  [[pdf](http://perso.ens-lyon.fr/jean-michel.muller/Expansions_ARITH_23.pdf)]
3. J.-M. Muller, N. Brisebarre, F. deDinechin, C.-P. Jeannerod, V. Lefevre etc.,
  *Handbook of Floating-Point Arithmetic*, Chapter 14.1.2, 2010.
4. Multiple precision arithmetic routines for GPUs [[code](https://homepages.laas.fr/mmjoldes/campary/)]
