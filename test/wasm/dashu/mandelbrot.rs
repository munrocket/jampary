use core::cmp::Ordering;
use dashu_float::FBig;

type F = FBig;

const MAX_W: usize = 512;
const MAX_H: usize = 512;

static mut PIXEL_BUF: [u8; MAX_W * MAX_H * 4] = [0; MAX_W * MAX_H * 4];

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
    let w = from_f64(width as f64, prec);
    let h = from_f64(height as f64, prec);

    let buf = unsafe { &mut *core::ptr::addr_of_mut!(PIXEL_BUF) };
    let mut id = 0usize;
    for j in 0..height {
        for i in 0..width {
            let cx = &(&tx - &tdx) + &(&tdx * from_f64((2 * i) as f64, prec) / &w);
            let cy = &(&ty + &tdy) - &(&tdy * from_f64((2 * j) as f64, prec) / &h);

            let mut xx = zero.clone();
            let mut xy = zero.clone();
            let mut yy = zero.clone();

            let mut iter = 0i32;
            loop {
                let sum = &xx + &yy;
                let inside = sum.cmp(&four) == Ordering::Less;
                iter += 1;
                if !(iter < max_iter && inside) {
                    break;
                }
                let x = &(&xx - &yy) + &cx;
                let y = &(&xy + &xy) + &cy;
                xx = (&x * &x).with_precision(prec).value();
                yy = (&y * &y).with_precision(prec).value();
                xy = (&x * &y).with_precision(prec).value();
            }
            colorize(buf, max_iter, iter - 1, id);
            id += 4;
        }
    }
}
