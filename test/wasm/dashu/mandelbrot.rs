use core::cmp::Ordering;
use core::hint::black_box;
use core::str::FromStr;
use dashu_float::{round::mode::HalfAway, DBig, FBig};

type F = FBig;
type BenchF = FBig<HalfAway, 2>;

const MAX_W: usize = 512;
const MAX_H: usize = 512;
const BENCH_N: usize = 64;
const BENCH_STRIDE: usize = 1024;
const PI_BUF_SIZE: usize = 36000;

static mut PIXEL_BUF: [u8; MAX_W * MAX_H * 4] = [0; MAX_W * MAX_H * 4];
static mut BENCH_STR_BUF: [u8; BENCH_N * BENCH_STRIDE] = [0; BENCH_N * BENCH_STRIDE];
static mut PI_STR_BUF: [u8; PI_BUF_SIZE] = [0; PI_BUF_SIZE];
static mut BENCH_POOL: Vec<BenchF> = Vec::new();
static mut BENCH_PREC: usize = 210;
static mut BENCH_DIGITS: usize = 63;

fn prec_bits(decimal_places: i32) -> usize {
    (decimal_places as f64 * 3.3219280948873626 + 0.999999) as usize
}

fn from_f64(v: f64, prec: usize) -> F {
    F::try_from(v).unwrap().with_precision(prec).value()
}

fn colorize(buf: &mut [u8], max_iter: i32, iter: i32, id: usize) {
    let color = if iter == max_iter {
        0
    } else {
        (256.0 * (max_iter - (iter * 25) % max_iter) as f64 / max_iter as f64) as i32
    };
    let color = color.clamp(0, 255) as u8;
    buf[id] = color;
    buf[id + 1] = color;
    buf[id + 2] = color;
    buf[id + 3] = 255;
}

#[no_mangle]
pub extern "C" fn pixels() -> *mut u8 {
    unsafe { core::ptr::addr_of_mut!(PIXEL_BUF) as *mut u8 }
}

#[no_mangle]
pub extern "C" fn mandelbrot(
    width: i32,
    height: i32,
    max_iter: i32,
    txv: f64,
    tyv: f64,
    tdxv: f64,
    tdyv: f64,
    decimal_places: i32,
) {
    let width = width as usize;
    let height = height as usize;
    let prec = prec_bits(decimal_places);
    let tx = from_f64(txv, prec);
    let ty = from_f64(tyv, prec);
    let tdx = from_f64(tdxv, prec);
    let tdy = from_f64(tdyv, prec);
    let four = from_f64(4.0, prec);
    let zero = from_f64(0.0, prec);
    let w = F::from(width).with_precision(prec).value();
    let h = F::from(height).with_precision(prec).value();

    // Same formula as JS/C: cx = (tx - tdx) + tdx*(2*i)/w
    let tx0 = &tx - &tdx;
    let ty0 = &ty + &tdy;

    let buf = unsafe { &mut *core::ptr::addr_of_mut!(PIXEL_BUF) };
    let mut id = 0usize;
    for j in 0..height {
        let cy = &ty0 - &(&tdy * F::from(2 * j) / &h);
        for i in 0..width {
            let cx = &tx0 + &(&tdx * F::from(2 * i) / &w);

            let mut xx = zero.clone();
            let mut xy = zero.clone();
            let mut yy = zero.clone();

            let mut iter = 0i32;
            loop {
                // FBig mul already rounds to the value's context precision.
                let sum = &xx + &yy;
                let inside = sum.cmp(&four) == Ordering::Less;
                iter += 1;
                if !(iter < max_iter && inside) {
                    break;
                }
                let x = &(&xx - &yy) + &cx;
                let y = &(&xy + &xy) + &cy;
                xx = &x * &x;
                yy = &y * &y;
                xy = &x * &y;
            }
            colorize(buf, max_iter, iter - 1, id);
            id += 4;
        }
    }
}

fn read_bench_str(idx: usize) -> &'static str {
    let base = idx * BENCH_STRIDE;
    let slice = unsafe { &(&*core::ptr::addr_of!(BENCH_STR_BUF))[base..base + BENCH_STRIDE] };
    let len = slice.iter().position(|&b| b == 0).unwrap_or(BENCH_STRIDE);
    core::str::from_utf8(&slice[..len]).unwrap()
}

#[no_mangle]
pub extern "C" fn str_buf() -> *mut u8 {
    unsafe { core::ptr::addr_of_mut!(BENCH_STR_BUF) as *mut u8 }
}

#[no_mangle]
pub extern "C" fn bench_init(count: i32, decimal_places: i32) {
    let n = (count as usize).min(BENCH_N);
    let prec = prec_bits(decimal_places);
    unsafe {
        BENCH_PREC = prec;
        BENCH_DIGITS = decimal_places.max(1) as usize;
        let pool = &mut *core::ptr::addr_of_mut!(BENCH_POOL);
        pool.clear();
        pool.reserve(n);
        for i in 0..n {
            let s = read_bench_str(i);
            let v = DBig::from_str(s)
                .unwrap()
                .with_base_and_precision::<2>(prec)
                .value();
            pool.push(v);
        }
    }
}

#[no_mangle]
pub extern "C" fn bench_op(op_id: i32, iters: i32) -> f64 {
    let (pool, prec, digits) = unsafe {
        (
            &*core::ptr::addr_of!(BENCH_POOL),
            BENCH_PREC,
            BENCH_DIGITS
        )
    };
    let mask = pool.len() - 1;
    let mut last: Option<BenchF> = None;
    for k in 0..(iters as usize) {
        let i = k & mask;
        let j = (k + 17) & mask;
        if op_id == 5 {
            let text = format!("{:.prec$}", pool[i].to_decimal().value(), prec = digits);
            black_box(text.len());
            last = Some(pool[i].clone());
            continue;
        }
        let res = match op_id {
            0 => &pool[i] + &pool[j],
            1 => &pool[i] - &pool[j],
            2 => &pool[i] * &pool[j],
            3 => &pool[i] / &pool[j],
            6 => pool[i].sin(),
            7 => pool[i].cos(),
            8 => pool[i].exp(),
            9 => pool[i].ln(),
            10 => pool[i].powf(&pool[j]),
            _ => DBig::from_str(read_bench_str(i))
                .unwrap()
                .with_base_and_precision::<2>(prec)
                .value(),
        };
        black_box(&res);
        last = Some(res);
    }
    match last {
        Some(v) => v.to_f64().value(),
        None => 0.0,
    }
}

#[no_mangle]
pub extern "C" fn pi_buf() -> *mut u8 {
    unsafe { core::ptr::addr_of_mut!(PI_STR_BUF) as *mut u8 }
}

#[no_mangle]
pub extern "C" fn chudnovsky_pi(digits: i32, guard: i32) -> i32 {
    let digits = digits.clamp(1, (PI_BUF_SIZE - 64) as i32) as usize;
    let work = digits + guard.max(0) as usize;
    let prec = prec_bits(work as i32) + 16;
    let terms = (digits + 13) / 14 + 2;

    let mut sum = BenchF::from(0u64).with_precision(prec).value();
    let mut m = BenchF::from(1u64).with_precision(prec).value();
    let mut l = BenchF::from(13591409u64).with_precision(prec).value();
    let mut x = BenchF::from(1u64).with_precision(prec).value();
    let c = BenchF::from(10939058860032000u64).with_precision(prec).value();
    let linear = BenchF::from(545140134u64).with_precision(prec).value();

    for k in 0..terms {
        let term = (&m * &l) / &x;
        if k == 0 {
            sum = term;
        } else if (k & 1) != 0 {
            sum = &sum - &term;
        } else {
            sum = &sum + &term;
        }
        let kk = (k + 1) as u64;
        let num = BenchF::from((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1))
            .with_precision(prec)
            .value();
        let den = BenchF::from(kk * kk * kk).with_precision(prec).value();
        m = (&m * &num) / &den;
        l = &l + &linear;
        x = &x * &c;
    }

    let sqrt10005 = BenchF::from(10005u64).with_precision(prec).value().sqrt();
    let c426880 = BenchF::from(426880u64).with_precision(prec).value();
    let pi = (&c426880 * &sqrt10005) / &sum;
    let dec = pi.with_base_and_precision::<10>(digits + 16).value();
    let text = format!("{:.prec$}", dec, prec = digits + 8);
    let bytes = text.as_bytes();
    let len = bytes.len().min(PI_BUF_SIZE - 1);
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(PI_STR_BUF);
        buf[..len].copy_from_slice(&bytes[..len]);
        buf[len] = 0;
    }
    len as i32
}
