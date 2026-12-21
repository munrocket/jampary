(function (root) {
  var UNBOUNDED = Infinity;
  var OPS_GRADES = [15, 26, 41, 56, 100, 200, 300, 500, 1000];
  var LIBRARY_ORDER = [
    'DoubleJs',
    'Jampary',
    'NaviaryBigDecimal',
    'FixedPoint',
    'GmpWasm',
    'LibbfWasm',
    'BigNumberJs',
    'YaffleBigDecimal',
    'SrknzlBigDecimal',
    'DecimalJs',
    'DashuWasm',
    'BigJs',
    'BigFloat32'
  ];

  var LIBRARIES = {
    Number: { maxDigits: 15, grade: '15' },
    Single: { maxDigits: 15, grade: '15' },
    'Jampary Single': { maxDigits: 15, grade: '15' },
    'Jampary Double': { maxDigits: 26, grade: '26' },
    DoubleJs: { maxDigits: 31, grade: '31' },
    'double.js': { maxDigits: 31, grade: '31' },
    'Jampary Triple': { maxDigits: 41, grade: '41' },
    'Jampary Quad': { maxDigits: 56, grade: '56' },
    Jampary: { maxDigits: UNBOUNDED, grade: '∞' },
    'Jampary Fixed': { maxDigits: UNBOUNDED, grade: '∞' },
    DecimalJs: { maxDigits: UNBOUNDED, grade: '∞' },
    'decimal.js': { maxDigits: UNBOUNDED, grade: '∞' },
    BigNumberJs: { maxDigits: UNBOUNDED, grade: '∞' },
    'bignumber.js': { maxDigits: UNBOUNDED, grade: '∞' },
    BigJs: { maxDigits: UNBOUNDED, grade: '∞' },
    'big.js': { maxDigits: UNBOUNDED, grade: '∞' },
    BigFloat32: { maxDigits: UNBOUNDED, grade: '∞' },
    YaffleBigDecimal: { maxDigits: UNBOUNDED, grade: '∞' },
    'Yaffle BigFloat': { maxDigits: UNBOUNDED, grade: '∞' },
    SrknzlBigDecimal: { maxDigits: UNBOUNDED, grade: '∞' },
    'bigdecimal.js': { maxDigits: UNBOUNDED, grade: '∞' },
    NaviaryBigDecimal: { maxDigits: UNBOUNDED, grade: '∞' },
    'Naviary BigDecimal': { maxDigits: UNBOUNDED, grade: '∞' },
    FixedPoint: { maxDigits: UNBOUNDED, grade: '∞' },
    'fixed-point': { maxDigits: UNBOUNDED, grade: '∞' },
    GmpWasm: { maxDigits: UNBOUNDED, grade: '∞' },
    LibbfWasm: { maxDigits: UNBOUNDED, grade: '∞' },
    DashuWasm: { maxDigits: UNBOUNDED, grade: '∞' }
  };

  function info(name) {
    return LIBRARIES[name] || { maxDigits: UNBOUNDED, grade: '∞' };
  }

  function maxDigits(name) {
    return info(name).maxDigits;
  }

  function gradeLabel(name) {
    return info(name).grade;
  }

  function supports(name, digits) {
    return maxDigits(name) >= digits;
  }

  function jamparyModeFor(digits) {
    if (digits <= 15) return 'number';
    if (digits <= 26) return 'double';
    if (digits <= 41) return 'triple';
    if (digits <= 56) return 'quad';
    return 'fixed';
  }

  root.JamparyGrades = {
    UNBOUNDED: UNBOUNDED,
    OPS_GRADES: OPS_GRADES,
    LIBRARY_ORDER: LIBRARY_ORDER,
    LIBRARIES: LIBRARIES,
    info: info,
    maxDigits: maxDigits,
    gradeLabel: gradeLabel,
    supports: supports,
    jamparyModeFor: jamparyModeFor
  };
})(typeof window !== 'undefined' ? window : globalThis);
