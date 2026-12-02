import { Frac, ONE, ZERO, f } from './fraction';
import type { Axis } from './model';

/**
 * 二维尺寸族的仿射有理数核心。
 *
 * 作者指定两个有理数参数 u、v（闭区间 + 正格点步长），并把父任务约束中的
 * 常数改写为 u、v 的仿射表达式 c0 + c1·u + c2·v。全部推导在 BigInt 分数上
 * 精确进行，与主草图一样不使用浮点。
 *
 * 坐标方程随后被消元成“每个坐标变量 = 关于 (u,v) 的仿射式”，制造界则是
 * 这些仿射式之间的线性不等式，在参数平面上表现为半平面交集（凸多边形）。
 */

/** c0 + c1·u + c2·v，三个系数全部为精确有理数。 */
export class Aff {
  constructor(
    readonly c0: Frac,
    readonly c1: Frac,
    readonly c2: Frac,
  ) {}

  static constant(value: Frac): Aff {
    return new Aff(value, ZERO, ZERO);
  }

  static ofParam(index: 0 | 1): Aff {
    return index === 0 ? new Aff(ZERO, ONE, ZERO) : new Aff(ZERO, ZERO, ONE);
  }

  add(other: Aff): Aff {
    return new Aff(this.c0.add(other.c0), this.c1.add(other.c1), this.c2.add(other.c2));
  }

  sub(other: Aff): Aff {
    return new Aff(this.c0.sub(other.c0), this.c1.sub(other.c1), this.c2.sub(other.c2));
  }

  neg(): Aff {
    return new Aff(this.c0.neg(), this.c1.neg(), this.c2.neg());
  }

  mulScalar(k: Frac): Aff {
    return new Aff(this.c0.mul(k), this.c1.mul(k), this.c2.mul(k));
  }

  /** 在 (u, v) 处取值。 */
  evalAt(u: Frac, v: Frac): Frac {
    return this.c0.add(this.c1.mul(u)).add(this.c2.mul(v));
  }

  isConstant(): boolean {
    return this.c1.isZero() && this.c2.isZero();
  }

  eq(other: Aff): boolean {
    return this.c0.eq(other.c0) && this.c1.eq(other.c1) && this.c2.eq(other.c2);
  }

  toCanonical(): string {
    return `Aff(${this.c0.toCanonical()}, ${this.c1.toCanonical()}, ${this.c2.toCanonical()})`;
  }
}

export const AFF_ZERO = new Aff(ZERO, ZERO, ZERO);
export const AFF_ONE = new Aff(ONE, ZERO, ZERO);

/** 接受整数、小数、分数、u、v、-u、2u、3/2v 等单个线性项。 */
export function parseAffTerm(input: string): Aff {
  const s = input.trim();
  if (!s) throw new Error('空仿射项');
  if (s === 'u' || s === '+u') return Aff.ofParam(0);
  if (s === 'v' || s === '+v') return Aff.ofParam(1);
  if (s === '-u') return Aff.ofParam(0).neg();
  if (s === '-v') return Aff.ofParam(1).neg();
  const paramMatch = /^([+-]?)(?:(.*?)(?:\s*\*\s*)?)?(u|v)$/.exec(s);
  if (paramMatch) {
    const sign = paramMatch[1] === '-' ? -1n : 1n;
    const coefText = paramMatch[2]?.trim();
    const coef = coefText ? f(coefText) : ONE;
    const signed = sign < 0n ? coef.neg() : coef;
    return paramMatch[3] === 'u' ? new Aff(ZERO, signed, ZERO) : new Aff(ZERO, ZERO, signed);
  }
  return Aff.constant(f(s));
}

/**
 * 解析仿射表达式，如 "w - 2"、"3/2 h + 1/4"、"u+v"、"5"。
 * 仅允许参数的一次幂（线性）；出现 u·v、u² 等非线性项会被拒绝。
 */
export function parseAffine(input: string, paramNames: [string, string] = ['u', 'v']): Aff {
  const s = input.trim();
  if (!s) throw new Error('空仿射表达式');
  const [uName, vName] = paramNames;
  if (uName === vName) throw new Error('两个参数不能同名');
  let c0 = ZERO;
  let c1 = ZERO;
  let c2 = ZERO;
  // 在 +/- 前断词，同时保留符号；先把参数名归一化为 u / v。
  const normalized = s
    .replaceAll(uName, 'u')
    .replaceAll(vName, 'v')
    .replace(/\s+/g, '');
  const tokenRe = /([+-]?[^+-]+)/g;
  let matched = '';
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(normalized)) !== null) {
    matched += token[1];
    const raw = token[1];
    if (raw.includes('u')) {
      if (raw.indexOf('u') !== raw.lastIndexOf('u') || raw.includes('v')) {
        throw new Error(`仿射表达式不允许参数相乘或高次项: ${input}`);
      }
      const body = raw.replace('u', '');
      const coef = body === '' || body === '+' ? ONE : body === '-' ? ONE.neg() : f(body);
      c1 = c1.add(coef);
    } else if (raw.includes('v')) {
      if (raw.indexOf('v') !== raw.lastIndexOf('v') || raw.includes('u')) {
        throw new Error(`仿射表达式不允许参数相乘或高次项: ${input}`);
      }
      const body = raw.replace('v', '');
      const coef = body === '' || body === '+' ? ONE : body === '-' ? ONE.neg() : f(body);
      c2 = c2.add(coef);
    } else {
      c0 = c0.add(f(raw));
    }
  }
  if (matched !== normalized) throw new Error(`无法解析仿射表达式: ${input}`);
  return new Aff(c0, c1, c2);
}

/** 参数化的硬约束：结构与 model.Constraint 对齐，但常数是仿射式。 */
export type AffConstraint =
  | { kind: 'fixed'; id: string; point: string; x: Aff; y: Aff }
  | { kind: 'sameX'; id: string; a: string; b: string }
  | { kind: 'sameY'; id: string; a: string; b: string }
  | { kind: 'horiz'; id: string; a: string; b: string; delta: Aff }
  | { kind: 'vert'; id: string; a: string; b: string; delta: Aff }
  | { kind: 'equalDiff'; id: string; axis: Axis; a: string; b: string; c: string; d: string };

export function affConstraintPoints(c: AffConstraint): string[] {
  switch (c.kind) {
    case 'fixed':
      return [c.point];
    case 'sameX':
    case 'sameY':
    case 'horiz':
    case 'vert':
      return [c.a, c.b];
    case 'equalDiff':
      return [c.a, c.b, c.c, c.d];
    default:
      return [];
  }
}

/** 一条关于坐标变量的方程：Σ coeffᵢ·xᵢ = rhs(u,v)。 */
export interface AffEquation {
  coeffs: Frac[];
  rhs: Aff;
  sources: string[];
}

export interface AffCompiledSystem {
  vars: string[];
  varIndex: Map<string, number>;
  equations: AffEquation[];
  sources: Map<string, AffConstraint>;
}

export function buildAffVarIndex(points: { id: string }[]): { vars: string[]; varIndex: Map<string, number> } {
  const vars: string[] = [];
  for (const p of points) {
    vars.push(`${p.id}:x`);
    vars.push(`${p.id}:y`);
  }
  const varIndex = new Map<string, number>();
  vars.forEach((key, i) => varIndex.set(key, i));
  return { vars, varIndex };
}

export function affConstraintVarKeys(c: AffConstraint): string[] {
  switch (c.kind) {
    case 'fixed':
      return [`${c.point}:x`, `${c.point}:y`];
    case 'sameX':
      return [`${c.a}:x`, `${c.b}:x`];
    case 'sameY':
      return [`${c.a}:y`, `${c.b}:y`];
    case 'horiz':
      return [`${c.a}:x`, `${c.b}:x`];
    case 'vert':
      return [`${c.a}:y`, `${c.b}:y`];
    case 'equalDiff':
      return [`${c.a}:${c.axis}`, `${c.b}:${c.axis}`, `${c.c}:${c.axis}`, `${c.d}:${c.axis}`];
    default:
      return [];
  }
}

export function compileAffConstraint(c: AffConstraint, varIndex: Map<string, number>): AffEquation[] {
  const n = varIndex.size;
  const make = (): Frac[] => Array.from({ length: n }, () => ZERO);
  const bump = (coeffs: Frac[], key: string, value: Frac) => {
    const idx = varIndex.get(key);
    if (idx === undefined) return;
    coeffs[idx] = coeffs[idx].add(value);
  };
  switch (c.kind) {
    case 'fixed': {
      const cx = make();
      bump(cx, `${c.point}:x`, ONE);
      const cy = make();
      bump(cy, `${c.point}:y`, ONE);
      return [
        { coeffs: cx, rhs: c.x, sources: [c.id] },
        { coeffs: cy, rhs: c.y, sources: [c.id] },
      ];
    }
    case 'sameX': {
      const coeffs = make();
      bump(coeffs, `${c.a}:x`, ONE);
      bump(coeffs, `${c.b}:x`, ONE.neg());
      return [{ coeffs, rhs: AFF_ZERO, sources: [c.id] }];
    }
    case 'sameY': {
      const coeffs = make();
      bump(coeffs, `${c.a}:y`, ONE);
      bump(coeffs, `${c.b}:y`, ONE.neg());
      return [{ coeffs, rhs: AFF_ZERO, sources: [c.id] }];
    }
    case 'horiz': {
      const coeffs = make();
      bump(coeffs, `${c.b}:x`, ONE);
      bump(coeffs, `${c.a}:x`, ONE.neg());
      return [{ coeffs, rhs: c.delta, sources: [c.id] }];
    }
    case 'vert': {
      const coeffs = make();
      bump(coeffs, `${c.b}:y`, ONE);
      bump(coeffs, `${c.a}:y`, ONE.neg());
      return [{ coeffs, rhs: c.delta, sources: [c.id] }];
    }
    case 'equalDiff': {
      const coeffs = make();
      bump(coeffs, `${c.b}:${c.axis}`, ONE);
      bump(coeffs, `${c.a}:${c.axis}`, ONE.neg());
      bump(coeffs, `${c.d}:${c.axis}`, ONE.neg());
      bump(coeffs, `${c.c}:${c.axis}`, ONE);
      return [{ coeffs, rhs: AFF_ZERO, sources: [c.id] }];
    }
    default:
      throw new Error('未知参数化约束类型');
  }
}

export function compileAffSystem(
  points: { id: string }[],
  constraints: AffConstraint[],
): AffCompiledSystem {
  const { vars, varIndex } = buildAffVarIndex(points);
  for (const c of constraints) {
    for (const key of affConstraintVarKeys(c)) {
      if (!varIndex.has(key)) throw new Error(`参数化约束 ${c.id} 引用了不存在的变量 ${key}`);
    }
  }
  const equations: AffEquation[] = [];
  for (const c of constraints) equations.push(...compileAffConstraint(c, varIndex));
  const sources = new Map<string, AffConstraint>();
  for (const c of constraints) sources.set(c.id, c);
  return { vars, varIndex, equations, sources };
}

/** 仿射式的人类可读形式，如 "w - 2"、"3/2·h + 1/4"。 */
export function affToDisplay(aff: Aff, paramNames: [string, string] = ['u', 'v']): string {
  const [uName, vName] = paramNames;
  const parts: string[] = [];
  const term = (coef: Frac, name: string) => {
    if (coef.isZero()) return;
    if (coef.eq(ONE)) parts.push(`+${name}`);
    else if (coef.eq(ONE.neg())) parts.push(`-${name}`);
    else parts.push(coef.isNegative() ? `${coef.toCanonical()}·${name}` : `+${coef.toCanonical()}·${name}`);
  };
  if (!aff.c0.isZero()) parts.push(aff.c0.toCanonical());
  term(aff.c1, uName);
  term(aff.c2, vName);
  if (parts.length === 0) return '0';
  return parts.join(' ').replace(/^\+/, '');
}

/** 描述一条参数化约束（用于界面与说明表）。 */
export function describeAffConstraint(c: AffConstraint, paramNames: [string, string]): string {
  switch (c.kind) {
    case 'fixed':
      return `固定 ${c.point} = (${affToDisplay(c.x, paramNames)}, ${affToDisplay(c.y, paramNames)})`;
    case 'sameX':
      return `${c.a} 与 ${c.b} 同 X`;
    case 'sameY':
      return `${c.a} 与 ${c.b} 同 Y`;
    case 'horiz':
      return `${c.a}→${c.b} 水平差 ${affToDisplay(c.delta, paramNames)}`;
    case 'vert':
      return `${c.a}→${c.b} 竖直差 ${affToDisplay(c.delta, paramNames)}`;
    case 'equalDiff':
      return `${c.a}→${c.b} 的 ${c.axis === 'x' ? 'X' : 'Y'} 差 = ${c.c}→${c.d} 的 ${c.axis === 'x' ? 'X' : 'Y'} 差`;
    default:
      return '未知参数化约束';
  }
}
