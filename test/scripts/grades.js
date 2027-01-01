(function (root) {
  var UNBOUNDED = Infinity;
  var OPS_GRADES = [15, 26, 41, 56, 60, 100, 300, 500, 1000];
  var LIBRARY_ORDER = [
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
    F64: { maxDigits: 15, grade: '15' },
    'Jampary F64': { maxDigits: 15, grade: '15' },
    'Jampary F64x2': { maxDigits: 26, grade: '26' },
    'Jampary F64x3': { maxDigits: 41, grade: '41' },
    'Jampary F64x4': { maxDigits: 56, grade: '56' },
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
    if (digits <= 15) return 'f64';
    if (digits <= 26) return 'f64x2';
    if (digits <= 41) return 'f64x3';
    if (digits <= 56) return 'f64x4';
    return 'fixed';
  }

  var CLASS_LABEL = {
    f64: 'F64',
    f64x2: 'F64x2',
    f64x3: 'F64x3',
    f64x4: 'F64x4',
    fixed: 'Fixed'
  };

  function classLabel(digits) {
    return CLASS_LABEL[jamparyModeFor(digits)];
  }

  function digitsClassLabel(digits) {
    return digits + ' | ' + classLabel(digits);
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
    jamparyModeFor: jamparyModeFor,
    classLabel: classLabel,
    digitsClassLabel: digitsClassLabel
  };
})(typeof window !== 'undefined' ? window : globalThis);
