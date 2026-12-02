import { Frac, ONE, ZERO, f } from './fraction';
import { Equation, rref } from './linalg';
import { Axis, Constraint } from './model';import {
  Aff,
  AffCompiledSystem,
  AffConstraint,
  affConstraintVarKeys,
  compileAffSystem,
} from './affine';

/**
 * 二维尺寸族工作区引擎。
 *
 * 输入：两个有理数参数（闭区间 + 正格点步长）、把父草图常数改写为仿射式的
 * 参数化坐标方程、以及线性制造界（边条宽 / 间隙 / 坐标非负）。
 *
 * 两条可互换的求解路线，输出同一份完整格点集合：
 *   - pointwise：枚举全部参数格点，逐点把仿射右端项实例化为常数后重新求解
 *     坐标方程，再检查制造界；
 *   - domain：先对增广矩阵做精确消元，得到每个坐标关于 (u,v) 的仿射式，再
 *     把制造界变为参数平面的半平面，裁剪出连续可行域（凸多边形），只在域内
 *     生成格点。
 *
 * 两条路线都只用线性等式 / 线性不等式：不引入面积、欧氏长度或碰撞等非线性
 * 条件。全部判定基于 BigInt 分数，无浮点。
 */

export interface ParamSpec {
  name: string;
  min: Frac;
  max: Frac;
  /** 正格点步长（必须 > 0）。 */
  step: Frac;
}

export type BoundKind = 'minStrip' | 'maxGap' | 'nonNeg';

/**
 * 线性制造界，全部为有向线性不等式：
 *   minStrip  最小边条宽：坐标(b,axis) − 坐标(a,axis) ≥ limit
 *   maxGap    最大间隙：  坐标(b,axis) − 坐标(a,axis) ≤ limit
 *   nonNeg    坐标非负：  坐标(a,axis) ≥ 0
 * 方向由点的选择顺序决定，与主草图“有向水平/竖直差”语义一致。
 */
export interface ManufacturingBound {
  id: string;
  kind: BoundKind;
  axis: Axis;
  a: string;
  b?: string;
  limit: Frac;
  note?: string;
}

export interface FamilyConfig {
  params: [ParamSpec, ParamSpec];
  constraints: AffConstraint[];
  bounds: ManufacturingBound[];
}

export interface LatticePoint {
  u: Frac;
  v: Frac;
}

export interface AcceptedPoint extends LatticePoint {
  /** 该格点下每个坐标变量（`点:轴`）的精确解。 */
  coords: Map<string, Frac>;
}

export interface BoundViolation {
  boundId: string;
  /** 违反时的实际坐标差值（非负界为实际坐标）。 */
  actual: Frac;
  limit: Frac;
  text: string;
}

export interface RejectedPoint extends LatticePoint {
  violations: BoundViolation[];
}

export interface HalfPlaneInfo {
  boundId: string;
  /** e(u,v) = c1·u + c2·v + c0 ≥ 0 */
  e: Aff;
  text: string;
}

export interface PolyVertex {
  u: Frac;
  v: Frac;
}

export type FamilyRejectReason = 'freedom' | 'incompatible' | 'invalid';

export interface FamilyRejection {
  status: 'rejected';
  reason: FamilyRejectReason;
  message: string;
  /** 自由度拒绝时仍可移动的坐标变量；相容性拒绝时的矛盾来源约束。 */
  freeVars?: string[];
  witness?: string[];
  /** 只在部分参数下成立的方程右端仿射式。 */
  conditionalExpr?: string;
}

export type FamilyEngine = 'pointwise' | 'domain';

export interface FamilyResult {
  status: 'ok';
  engine: FamilyEngine;
  complete: boolean;
  examined: number;
  totalGrid: number;
  budget: number;
  accepted: AcceptedPoint[];
  rejected: RejectedPoint[];
  /** 连续可行域（半平面交集）的多边形顶点，精确分数；空集时为 null。 */
  polygon: PolyVertex[] | null;
  continuousEmpty: boolean;
  halfPlanes: HalfPlaneInfo[];
  /** 消元得到的坐标仿射式（domain 路线的产物；pointwise 路线同样计算以便绘图）。 */
  coordinateAff: Map<string, Aff>;
  paramNames: [string, string];
  /** 输入指纹：配置或父草图变化后旧结果即失效。 */
  fingerprint: string;
}

/** 单次枚举允许的最大格点数，超出直接拒绝执行而不是静默截断。 */
export const MAX_GRID = 250_000;

// ---------------------------------------------------------------------------
// 仿射右端项的精确高斯-若尔当消元
// ---------------------------------------------------------------------------

interface AffReduced {
  rows: Frac[][];
  rhs: Aff[];
  rowSources: string[][];
  pivots: number[];
  freeCols: number[];
  inconsistent: { sources: string[]; expr: Aff } | null;
}

function rrefAff(inputRows: Frac[][], inputRhs: Aff[], ncols: number, inputSources: string[][]): AffReduced {
  const rows = inputRows.map((r) => r.slice());
  const rhs = inputRhs.slice();
  const rowSources = inputSources.map((s) => s.slice());
  let pivotRow = 0;
  const pivots: number[] = [];

  for (let col = 0; col < ncols && pivotRow < rows.length; col += 1) {
    let found = -1;
    for (let r = pivotRow; r < rows.length; r += 1) {
      if (!rows[r][col].isZero()) {
        found = r;
        break;
      }
    }
    if (found < 0) continue;
    if (found !== pivotRow) {
      [rows[found], rows[pivotRow]] = [rows[pivotRow], rows[found]];
      [rhs[found], rhs[pivotRow]] = [rhs[pivotRow], rhs[found]];
      [rowSources[found], rowSources[pivotRow]] = [rowSources[pivotRow], rowSources[found]];
    }
    const pivot = rows[pivotRow][col];
    if (!pivot.eq(ONE)) {
      for (let c = col; c < ncols; c += 1) rows[pivotRow][c] = rows[pivotRow][c].div(pivot);
      rhs[pivotRow] = rhs[pivotRow].mulScalar(ONE.div(pivot));
    }
    for (let r = 0; r < rows.length; r += 1) {
      if (r === pivotRow) continue;
      const factor = rows[r][col];
      if (factor.isZero()) continue;
      for (let c = col; c < ncols; c += 1) {
        rows[r][c] = rows[r][c].sub(factor.mul(rows[pivotRow][c]));
      }
      rhs[r] = rhs[r].sub(rhs[pivotRow].mulScalar(factor));
      const merged = new Set(rowSources[r]);
      for (const s of rowSources[pivotRow]) merged.add(s);
      rowSources[r] = [...merged];
    }
    pivots.push(col);
    pivotRow += 1;
  }

  let inconsistent: AffReduced['inconsistent'] = null;
  for (let r = 0; r < rows.length; r += 1) {
    const allZero = rows[r].every((v) => v.isZero());
    if (allZero && !affIsZero(rhs[r])) {
      inconsistent = { sources: rowSources[r].slice(), expr: rhs[r] };
      break;
    }
  }
  const pivotSet = new Set(pivots);
  const freeCols: number[] = [];
  for (let c = 0; c < ncols; c += 1) if (!pivotSet.has(c)) freeCols.push(c);
  return { rows, rhs, rowSources, pivots, freeCols, inconsistent };
}

function affIsZero(a: Aff): boolean {
  return a.c0.isZero() && a.c1.isZero() && a.c2.isZero();
}

// ---------------------------------------------------------------------------
// 几何层面的整族校验：唯一解 / 自由度 / 参数条件相容
// ---------------------------------------------------------------------------

export type GeometryAnalysis =
  | { ok: true; coordinateAff: Map<string, Aff>; system: AffCompiledSystem; rank: number }
  | { ok: false; reason: FamilyRejectReason; message: string; freeVars?: string[]; witness?: string[]; conditionalExpr?: string };

export function analyzeFamilyGeometry(pointIds: string[], config: FamilyConfig): GeometryAnalysis {
  const points = pointIds.map((id) => ({ id }));
  let system: AffCompiledSystem;
  try {
    system = compileAffSystem(points, config.constraints);
  } catch (err) {
    return { ok: false, reason: 'invalid', message: (err as Error).message };
  }
  const reduced = rrefAff(
    system.equations.map((e) => e.coeffs),
    system.equations.map((e) => e.rhs),
    system.vars.length,
    system.equations.map((e) => e.sources),
  );

  if (reduced.inconsistent) {
    // 0 = 非零仿射式：方程只可能在部分参数下相容，整族先明确拒绝。
    return {
      ok: false,
      reason: 'incompatible',
      message: '坐标方程存在只在部分参数下成立的相容条件，该尺寸族被拒绝（制造界无法挽救参数条件矛盾）',
      witness: reduced.inconsistent.sources,
      conditionalExpr: reduced.inconsistent.expr.toCanonical(),
    };
  }
  if (reduced.freeCols.length > 0) {
    return {
      ok: false,
      reason: 'freedom',
      message: `坐标方程对参数仍有 ${reduced.freeCols.length} 个自由度，无法保证每组形状唯一，该尺寸族被拒绝`,
      freeVars: reduced.freeCols.map((c) => system.vars[c]),
    };
  }

  const coordinateAff = new Map<string, Aff>();
  reduced.pivots.forEach((col, rowIdx) => {
    coordinateAff.set(system.vars[col], reduced.rhs[rowIdx]);
  });
  return { ok: true, coordinateAff, system, rank: reduced.pivots.length };
}

// ---------------------------------------------------------------------------
// 制造界 → 参数平面半平面
// ---------------------------------------------------------------------------

function coordKey(point: string, axis: Axis): string {
  return `${point}:${axis}`;
}

export function boundLabel(bound: ManufacturingBound): string {
  const axisText = bound.axis === 'x' ? 'X' : 'Y';
  switch (bound.kind) {
    case 'minStrip':
      return `最小边条宽 ${bound.a}→${bound.b ?? ''} 的 ${axisText} 差 ≥ ${bound.limit.toDisplay()}`;
    case 'maxGap':
      return `最大间隙 ${bound.a}→${bound.b ?? ''} 的 ${axisText} 差 ≤ ${bound.limit.toDisplay()}`;
    case 'nonNeg':
      return `坐标 ${bound.a}.${axisText} ≥ 0`;
    default:
      return '未知制造界';
  }
}

export function boundText(bound: ManufacturingBound, actual: Frac): string {
  return `${boundLabel(bound)}（实际 ${actual.toDisplay()}）`;
}

/** 在一组具体坐标上评估制造界；两条引擎共用，保证违反说明逐字一致。 */
export function evaluateBound(
  bound: ManufacturingBound,
  coords: Map<string, Frac>,
): { ok: boolean; actual: Frac; violation: BoundViolation } {
  const va = coords.get(coordKey(bound.a, bound.axis));
  if (va === undefined) throw new Error(`制造界 ${bound.id} 引用了未知点 ${bound.a}`);
  let actual: Frac;
  let ok: boolean;
  if (bound.kind === 'nonNeg') {
    actual = va;
    ok = !va.isNegative();
  } else {
    if (!bound.b) throw new Error(`制造界 ${bound.id} 缺少第二个点`);
    const vb = coords.get(coordKey(bound.b, bound.axis));
    if (vb === undefined) throw new Error(`制造界 ${bound.id} 引用了未知点 ${bound.b}`);
    actual = vb.sub(va);
    ok = bound.kind === 'minStrip' ? actual.cmp(bound.limit) >= 0 : actual.cmp(bound.limit) <= 0;
  }
  const text = boundText(bound, actual);
  return { ok, actual, violation: { boundId: bound.id, actual, limit: bound.kind === 'nonNeg' ? ZERO : bound.limit, text } };
}

function buildHalfPlanes(
  config: FamilyConfig,
  coordinateAff: Map<string, Aff>,
): HalfPlaneInfo[] {
  const out: HalfPlaneInfo[] = [];
  for (const bound of config.bounds) {
    const ga = coordinateAff.get(coordKey(bound.a, bound.axis));
    if (!ga) throw new Error(`制造界 ${bound.id} 引用了未知点 ${bound.a}`);
    let e: Aff;
    if (bound.kind === 'nonNeg') {
      // g(a) >= 0
      e = ga;
    } else {
      if (!bound.b) throw new Error(`制造界 ${bound.id} 缺少第二个点`);
      const gb = coordinateAff.get(coordKey(bound.b, bound.axis));
      if (!gb) throw new Error(`制造界 ${bound.id} 引用了未知点 ${bound.b}`);
      const diff = gb.sub(ga);
      if (bound.kind === 'minStrip') {
        // diff >= limit  ⇔  diff - limit >= 0
        e = diff.sub(Aff.constant(bound.limit));
      } else {
        // diff <= limit  ⇔  limit - diff >= 0
        e = Aff.constant(bound.limit).sub(diff);
      }
    }
    out.push({ boundId: bound.id, e, text: boundLabel(bound) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 精确凸多边形裁剪（Sutherland–Hodgman，全部 Frac 运算）
// ---------------------------------------------------------------------------

function halfPlaneValue(e: Aff, p: PolyVertex): Frac {
  return e.c1.mul(p.u).add(e.c2.mul(p.v)).add(e.c0);
}

/** 供外部（验收、界面）在某格点评估半平面 e(u,v) 的值。 */
export function halfPlaneValueAt(e: Aff, p: LatticePoint): Frac {
  return halfPlaneValue(e, p);
}

function intersectEdge(p: PolyVertex, q: PolyVertex, vp: Frac, vq: Frac): PolyVertex {
  // t = vp / (vp - vq)，直线 e=0 上的分点；vp、vq 异号或其一为零。
  const t = vp.div(vp.sub(vq));
  return {
    u: p.u.add(t.mul(q.u.sub(p.u))),
    v: p.v.add(t.mul(q.v.sub(p.v))),
  };
}

function clipPolygon(poly: PolyVertex[], e: Aff): PolyVertex[] {
  if (poly.length === 0) return poly;
  // 常数半平面：与参数无关。
  if (e.c1.isZero() && e.c2.isZero()) {
    return e.c0.isNegative() ? [] : poly;
  }
  const out: PolyVertex[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const vp = halfPlaneValue(e, p);
    const vq = halfPlaneValue(e, q);
    const inP = !vp.isNegative();
    const inQ = !vq.isNegative();
    if (inP && inQ) {
      out.push(q);
    } else if (inP && !inQ) {
      out.push(intersectEdge(p, q, vp, vq));
    } else if (!inP && inQ) {
      out.push(intersectEdge(p, q, vp, vq));
      out.push(q);
    }
  }
  return dedupePoly(out);
}

function dedupePoly(poly: PolyVertex[]): PolyVertex[] {
  const out: PolyVertex[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || !(last.u.eq(p.u) && last.v.eq(p.v))) out.push(p);
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first.u.eq(last.u) && first.v.eq(last.v)) out.pop();
  }
  return out;
}

function initialRectangle(params: [ParamSpec, ParamSpec]): PolyVertex[] {
  const [pu, pv] = params;
  return [
    { u: pu.min, v: pv.min },
    { u: pu.max, v: pv.min },
    { u: pu.max, v: pv.max },
    { u: pu.min, v: pv.max },
  ];
}

/**
 * 直接在凸多边形内部枚举格点（半平面路线的“只生成域内格点”）：对每个参数 v
 * 格点行，求水平线与多边形各边的精确交点，得到 u 的闭区间，再只生成落在该
 * 区间内的 u 格点。边界点（含恰落在斜边上的格点）按闭区间纳入。全部运算
 * 使用 BigInt 分数，无浮点取整误差。
 */
export function latticePointsInPolygon(polygon: PolyVertex[], config: FamilyConfig): LatticePoint[] {
  if (polygon.length < 3) return [];
  const uValues = gridValues(config.params[0]);
  const vValues = gridValues(config.params[1]);
  const out: LatticePoint[] = [];
  for (const v0 of vValues) {
    const crossings: Frac[] = [];
    for (let i = 0; i < polygon.length; i += 1) {
      const p = polygon[i];
      const q = polygon[(i + 1) % polygon.length];
      const vLo = p.v.cmp(q.v) <= 0 ? p.v : q.v;
      const vHi = p.v.cmp(q.v) <= 0 ? q.v : p.v;
      if (v0.cmp(vLo) < 0 || v0.cmp(vHi) > 0) continue;
      if (p.v.eq(q.v)) {
        // 水平边：该行沿此边，两端 u 都属于可行区间。
        crossings.push(p.u, q.u);
        continue;
      }
      const t = v0.sub(p.v).div(q.v.sub(p.v));
      crossings.push(p.u.add(t.mul(q.u.sub(p.u))));
    }
    if (crossings.length === 0) continue;
    let uLo = crossings[0];
    let uHi = crossings[0];
    for (const c of crossings) {
      if (c.cmp(uLo) < 0) uLo = c;
      if (c.cmp(uHi) > 0) uHi = c;
    }
    for (const u of uValues) {
      if (u.cmp(uLo) >= 0 && u.cmp(uHi) <= 0) out.push({ u, v: v0 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 格点枚举
// ---------------------------------------------------------------------------

export function gridValues(spec: ParamSpec): Frac[] {
  if (spec.step.isZero() || spec.step.isNegative()) {
    throw new Error(`参数 ${spec.name} 的步长必须为正数`);
  }
  if (spec.min.cmp(spec.max) > 0) throw new Error(`参数 ${spec.name} 的区间下界大于上界`);
  const values: Frac[] = [];
  let cur = spec.min;
  let guard = 0;
  while (cur.cmp(spec.max) <= 0) {
    values.push(cur);
    cur = cur.add(spec.step);
    guard += 1;
    if (guard > MAX_GRID) throw new Error('格点数量超过安全上限，请缩小区间或加大步长');
  }
  return values;
}

export function gridPoints(config: FamilyConfig): LatticePoint[] {
  const us = gridValues(config.params[0]);
  const vs = gridValues(config.params[1]);
  if (us.length * vs.length > MAX_GRID) {
    throw new Error(`格点数量 ${us.length * vs.length} 超过安全上限 ${MAX_GRID}`);
  }
  const out: LatticePoint[] = [];
  for (const u of us) {
    for (const v of vs) out.push({ u, v });
  }
  return out;
}

function pointKey(p: LatticePoint): string {
  return `${p.u.toCanonical()}|${p.v.toCanonical()}`;
}

function coordsFromAffine(coordinateAff: Map<string, Aff>, p: LatticePoint): Map<string, Frac> {
  const coords = new Map<string, Frac>();
  for (const [key, aff] of coordinateAff) coords.set(key, aff.evalAt(p.u, p.v));
  return coords;
}

function violationsAt(
  config: FamilyConfig,
  coords: Map<string, Frac>,
): BoundViolation[] {
  const violations: BoundViolation[] = [];
  for (const bound of config.bounds) {
    const res = evaluateBound(bound, coords);
    if (!res.ok) violations.push(res.violation);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// 路线 A：逐点求解
// ---------------------------------------------------------------------------

function enumeratePointwise(
  system: AffCompiledSystem,
  config: FamilyConfig,
  points: LatticePoint[],
  budget: number,
): { accepted: AcceptedPoint[]; rejected: RejectedPoint[]; examined: number } {
  const accepted: AcceptedPoint[] = [];
  const rejected: RejectedPoint[] = [];
  let examined = 0;
  for (const p of points) {
    if (examined >= budget) break;
    examined += 1;
    // 把仿射右端项在本格点实例化为常数，重新求解整套坐标方程。
    const equations: Equation[] = system.equations.map((eq) => ({
      coeffs: eq.coeffs,
      rhs: eq.rhs.evalAt(p.u, p.v),
      sources: eq.sources,
    }));
    const reduced = rref(
      equations.map((e) => e.coeffs),
      equations.map((e) => e.rhs),
      system.vars.length,
      equations.map((e) => e.sources),
    );
    if (reduced.inconsistent || reduced.freeCols.length > 0) {
      // 整族校验已排除这种情况；防御性记录为几何拒绝。
      rejected.push({
        ...p,
        violations: [
          {
            boundId: '__geometry__',
            actual: ZERO,
            limit: ZERO,
            text: reduced.inconsistent ? '坐标方程在该格点不相容' : '坐标方程在该格点仍有自由度',
          },
        ],
      });
      continue;
    }
    const coords = new Map<string, Frac>();
    reduced.pivots.forEach((col, rowIdx) => coords.set(system.vars[col], reduced.rhs[rowIdx]));
    const violations = violationsAt(config, coords);
    if (violations.length === 0) accepted.push({ ...p, coords });
    else rejected.push({ ...p, violations });
  }
  return { accepted, rejected, examined };
}

// ---------------------------------------------------------------------------
// 路线 B：消元 + 半平面裁剪
// ---------------------------------------------------------------------------

function enumerateByDomain(
  coordinateAff: Map<string, Aff>,
  halfPlanes: HalfPlaneInfo[],
  polygon: PolyVertex[] | null,
  config: FamilyConfig,
  points: LatticePoint[],
  budget: number,
): { accepted: AcceptedPoint[]; rejected: RejectedPoint[]; examined: number } {
  const accepted: AcceptedPoint[] = [];
  const rejected: RejectedPoint[] = [];
  let examined = 0;
  const fullRun = budget >= points.length && polygon !== null;
  // 完整计算时，可行格点直接由凸多边形内行枚举产生（只生成域内格点），
  // 而不是逐个试探；半平面判定仍在每个格点上交叉校验。
  const insideKeys = fullRun
    ? new Set(latticePointsInPolygon(polygon, config).map((p) => pointKey(p)))
    : null;
  for (const p of points) {
    if (examined >= budget) break;
    examined += 1;
    const coords = coordsFromAffine(coordinateAff, p);
    const insideHp = halfPlanes.every((hp) => !halfPlaneValue(hp.e, p).isNegative());
    const insidePoly = insideKeys ? insideKeys.has(pointKey(p)) : insideHp;
    if (fullRun && insideHp !== insidePoly) {
      // 防御性不变量：多边形枚举与半平面判定必须逐格点一致，否则说明裁剪有误。
      throw new Error(`内部错误：格点 (${p.u.toCanonical()},${p.v.toCanonical()}) 的多边形枚举与半平面判定不一致`);
    }
    if (!insidePoly) {
      rejected.push({ ...p, violations: violationsAt(config, coords) });
    } else {
      accepted.push({ ...p, coords });
    }
  }
  return { accepted, rejected, examined };
}

// ---------------------------------------------------------------------------
// 配置校验与指纹
// ---------------------------------------------------------------------------

export function validateConfig(pointIds: string[], config: FamilyConfig): string[] {
  const errors: string[] = [];
  const idSet = new Set(pointIds);
  const [pu, pv] = config.params;
  if (!pu.name.trim() || !pv.name.trim()) errors.push('两个参数都必须命名');
  if (pu.name === pv.name) errors.push('两个参数不能同名');
  for (const spec of config.params) {
    if (spec.step.isZero() || spec.step.isNegative()) errors.push(`参数 ${spec.name} 的步长必须为正有理数`);
    if (spec.min.cmp(spec.max) > 0) errors.push(`参数 ${spec.name} 的区间下界不能大于上界`);
  }
  const boundIds = new Set<string>();
  for (const bound of config.bounds) {
    if (boundIds.has(bound.id)) errors.push(`制造界编号重复: ${bound.id}`);
    boundIds.add(bound.id);
    if (!idSet.has(bound.a)) errors.push(`制造界 ${bound.id} 引用了未知点 ${bound.a}`);
    if (bound.b && !idSet.has(bound.b)) errors.push(`制造界 ${bound.id} 引用了未知点 ${bound.b}`);
    if (bound.kind !== 'nonNeg' && !bound.b) errors.push(`制造界 ${bound.id} 需要两个点`);
    if (bound.kind !== 'nonNeg' && bound.limit.isNegative()) {
      errors.push(`制造界 ${bound.id} 的界值必须是非负有理数`);
    }
  }
  for (const c of config.constraints) {
    for (const key of affConstraintVarKeys(c)) {
      const pid = key.slice(0, key.lastIndexOf(':'));
      if (!idSet.has(pid)) errors.push(`参数化约束 ${c.id} 引用了未知点 ${pid}`);
    }
  }
  return errors;
}

/**
 * 输入指纹：参数区间/步长、参数化约束、制造界或父草图点结构任一变化都会改变
 * 指纹，UI 据此把旧域标记为失效。
 */
export function familyFingerprint(pointIds: string[], config: FamilyConfig, parentFingerprint: string): string {
  const parts: string[] = [`parent:${parentFingerprint}`, `points:${pointIds.slice().sort().join(',')}`];
  for (const spec of config.params) {
    parts.push(`param:${spec.name}[${spec.min.toCanonical()},${spec.max.toCanonical()}]/${spec.step.toCanonical()}`);
  }
  for (const c of config.constraints) parts.push(`c:${JSON.stringify(affConstraintToJson(c))}`);
  for (const b of config.bounds) {
    parts.push(
      `b:${b.id}|${b.kind}|${b.axis}|${b.a}|${b.b ?? ''}|${b.limit.toCanonical()}|${b.note ?? ''}`,
    );
  }
  return parts.join('||');
}

function affConstraintToJson(c: AffConstraint): Record<string, unknown> {
  const base: Record<string, unknown> = { kind: c.kind, id: c.id };
  switch (c.kind) {
    case 'fixed':
      return { ...base, point: c.point, x: c.x.toCanonical(), y: c.y.toCanonical() };
    case 'sameX':
    case 'sameY':
      return { ...base, a: c.a, b: c.b };
    case 'horiz':
    case 'vert':
      return { ...base, a: c.a, b: c.b, delta: c.delta.toCanonical() };
    case 'equalDiff':
      return { ...base, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
    default:
      return base;
  }
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export interface ComputeOptions {
  engine?: FamilyEngine;
  /** 最多检查多少个格点；默认全部。 */
  budget?: number;
}

export function computeFamily(
  pointIds: string[],
  config: FamilyConfig,
  parentFingerprint: string,
  options: ComputeOptions = {},
): FamilyResult | FamilyRejection {
  const configErrors = validateConfig(pointIds, config);
  if (configErrors.length > 0) {
    return { status: 'rejected', reason: 'invalid', message: configErrors.join('；') };
  }
  const analysis = analyzeFamilyGeometry(pointIds, config);
  if (!analysis.ok) {
    return {
      status: 'rejected',
      reason: analysis.reason,
      message: analysis.message,
      freeVars: analysis.freeVars,
      witness: analysis.witness,
      conditionalExpr: analysis.conditionalExpr,
    };
  }

  const allGrid = gridPoints(config);
  const totalGrid = allGrid.length;
  const budget = Math.min(options.budget ?? totalGrid, totalGrid);
  const halfPlanes = buildHalfPlanes(config, analysis.coordinateAff);

  let polygon: PolyVertex[] | null = initialRectangle(config.params);
  for (const hp of halfPlanes) {
    if (polygon === null) break;
    polygon = clipPolygon(polygon, hp.e);
    if (polygon.length === 0) {
      polygon = null;
      break;
    }
  }
  const continuousEmpty = polygon === null;

  const engine: FamilyEngine = options.engine ?? 'domain';
  const run =
    engine === 'pointwise'
      ? enumeratePointwise(analysis.system, config, allGrid, budget)
      : enumerateByDomain(analysis.coordinateAff, halfPlanes, polygon, config, allGrid, budget);

  return {
    status: 'ok',
    engine,
    complete: run.examined === totalGrid,
    examined: run.examined,
    totalGrid,
    budget,
    accepted: run.accepted,
    rejected: run.rejected,
    polygon,
    continuousEmpty,
    halfPlanes,
    coordinateAff: analysis.coordinateAff,
    paramNames: [config.params[0].name, config.params[1].name],
    fingerprint: familyFingerprint(pointIds, config, parentFingerprint),
  };
}

/** 找某个已验证格点（供界面预览）；部分计算时只在已检查集合中查找。 */
export function findAccepted(result: FamilyResult, p: LatticePoint): AcceptedPoint | undefined {
  return result.accepted.find((q) => q.u.eq(p.u) && q.v.eq(p.v));
}

export function isAccepted(result: FamilyResult, p: LatticePoint): boolean {
  return findAccepted(result, p) !== undefined;
}

export function isRejected(result: FamilyResult, p: LatticePoint): RejectedPoint | undefined {
  return result.rejected.find((q) => q.u.eq(p.u) && q.v.eq(p.v));
}

/** 两条引擎在相同预算下必须给出完全一致的格点分类（测试与自检用）。 */
export function enginesAgree(
  pointIds: string[],
  config: FamilyConfig,
  parentFingerprint: string,
  budget?: number,
): { agree: boolean; detail: string } {
  const a = computeFamily(pointIds, config, parentFingerprint, { engine: 'pointwise', budget });
  const b = computeFamily(pointIds, config, parentFingerprint, { engine: 'domain', budget });
  if (a.status !== b.status) return { agree: false, detail: 'status 不同' };
  if (a.status === 'rejected' || b.status === 'rejected') return { agree: true, detail: 'both rejected' };
  const ka = new Set(a.accepted.map((p) => pointKey(p)));
  const kb = new Set(b.accepted.map((p) => pointKey(p)));
  if (ka.size !== kb.size || [...ka].some((k) => !kb.has(k))) {
    return { agree: false, detail: 'accepted 集合不同' };
  }
  const ra = new Map(a.rejected.map((p) => [pointKey(p), p.violations.map((v) => v.boundId).join(',')]));
  const rb = new Map(b.rejected.map((p) => [pointKey(p), p.violations.map((v) => v.boundId).join(',')]));
  if (ra.size !== rb.size || [...ra].some(([k, v]) => rb.get(k) !== v)) {
    return { agree: false, detail: 'rejected 集合或违反制造界不同' };
  }
  return { agree: true, detail: `各 ${ka.size} 个可行格点、${ra.size} 个拒绝格点，逐条一致` };
}

// ---------------------------------------------------------------------------
// 实例化：把一个格点变成带来源参数的独立工程
// ---------------------------------------------------------------------------

export function instantiateConstraints(config: FamilyConfig, p: LatticePoint): Constraint[] {
  return config.constraints.map((c): Constraint => {
    switch (c.kind) {
      case 'fixed':
        return { kind: 'fixed' as const, id: c.id, point: c.point, x: c.x.evalAt(p.u, p.v), y: c.y.evalAt(p.u, p.v) };
      case 'sameX':
      case 'sameY':
        return { kind: c.kind, id: c.id, a: c.a, b: c.b };
      case 'horiz':
      case 'vert':
        return { kind: c.kind, id: c.id, a: c.a, b: c.b, delta: c.delta.evalAt(p.u, p.v) };
      case 'equalDiff':
        return { kind: 'equalDiff' as const, id: c.id, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
      default:
        throw new Error('未知参数化约束类型');
    }
  });
}

export interface DocProvenance {
  kind: 'family-instance';
  sourceProjectId: string;
  sourceProjectName: string;
  paramNames: [string, string];
  paramValues: [string, string];
  engine: FamilyEngine;
  fingerprint: string;
  createdAt: string;
}

export function makeProvenance(
  source: { id: string; name: string },
  result: FamilyResult,
  p: LatticePoint,
): DocProvenance {
  return {
    kind: 'family-instance',
    sourceProjectId: source.id,
    sourceProjectName: source.name,
    paramNames: result.paramNames,
    paramValues: [p.u.toCanonical(), p.v.toCanonical()],
    engine: result.engine,
    fingerprint: result.fingerprint,
    createdAt: new Date().toISOString(),
  };
}

/** 便捷构造：有理数参数规格。 */
export function paramSpec(name: string, min: string, max: string, step: string): ParamSpec {
  const spec: ParamSpec = { name, min: f(min), max: f(max), step: f(step) };
  if (spec.step.isZero() || spec.step.isNegative()) throw new Error('步长必须为正有理数');
  if (spec.min.cmp(spec.max) > 0) throw new Error('区间下界不能大于上界');
  return spec;
}

/**
 * 从普通草图的常数约束派生一份尺寸族配置：所有常数先变成“常数仿射式”
 * （参数系数为 0），作者再通过内联编辑器把需要的常数改写为含两参数的仿射式。
 * 默认两个参数各取 [0,20]、步长 1；制造界初始为空，由作者按需添加。
 */
export function deriveFamilyConfig(
  constraints: Constraint[],
  params?: [ParamSpec, ParamSpec],
): FamilyConfig {
  const useParams: [ParamSpec, ParamSpec] = params ?? [
    paramSpec('u', '0', '20', '1'),
    paramSpec('v', '0', '20', '1'),
  ];
  const affConstraints: AffConstraint[] = constraints.map((c): AffConstraint => {
    switch (c.kind) {
      case 'fixed':
        return { kind: 'fixed', id: c.id, point: c.point, x: Aff.constant(c.x), y: Aff.constant(c.y) };
      case 'sameX':
      case 'sameY':
        return { kind: c.kind, id: c.id, a: c.a, b: c.b };
      case 'horiz':
      case 'vert':
        return { kind: c.kind, id: c.id, a: c.a, b: c.b, delta: Aff.constant(c.delta) };
      case 'equalDiff':
        return { kind: 'equalDiff', id: c.id, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
      default:
        throw new Error('未知约束类型');
    }
  });
  return { params: useParams, constraints: affConstraints, bounds: [] };
}

export { f, Frac, Aff };
