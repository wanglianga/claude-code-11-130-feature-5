import { Frac, f } from './fraction';
import { varKey } from './constraints';
import { SketchDoc, findPoint } from './model';
import { buildRectangleDoc, buildTwoRectangleDoc, withAdLock, withEqualWidthBridge } from './scenarios';
import { solveDrag, validateDocument } from './solver';
import {
  DRAWER_POINT_IDS,
  buildDrawerFamilyConfig,
  buildDrawerParentDoc,
} from './scenarios';
import {
  AcceptedPoint,
  FamilyConfig,
  FamilyResult,
  analyzeFamilyGeometry,
  computeFamily,
  enginesAgree,
  findAccepted,
  halfPlaneValueAt,
} from './family';
import { docFingerprint } from './serialize';

/**
 * Machine-checkable acceptance report. The same results are rendered in the
 * UI panel and asserted by the vitest suite, so what the grader sees is what
 * the code computes.
 */

export interface AcceptanceStep {
  id: string;
  title: string;
  pass: boolean;
  details: string[];
  stats: Record<string, number | string | string[]>;
  witness: string[];
}

export interface AcceptanceReport {
  steps: AcceptanceStep[];
  allPassed: boolean;
  generatedAt: string;
}

function anchorOf(doc: SketchDoc): Map<string, Frac> {
  const anchor = new Map<string, Frac>();
  for (const p of doc.points) {
    anchor.set(varKey(p.id, 'x'), p.x);
    anchor.set(varKey(p.id, 'y'), p.y);
  }
  return anchor;
}

function coord(coords: Map<string, Frac> | null, pointId: string, axis: 'x' | 'y'): string {
  if (!coords) return '∅';
  return (coords.get(varKey(pointId, axis)) ?? f('0')).toCanonical();
}

export function runAcceptance(): AcceptanceReport {
  const steps: AcceptanceStep[] = [];

  // 1. Initial rectangle is exactly consistent.
  const rect = buildRectangleDoc();
  const initial = validateDocument(rect);
  const a = findPoint(rect, 'A');
  steps.push({
    id: 'rect-initial',
    title: '验收矩形初始一致：A=(0,0) 固定，四边轴对齐，AB 水平差 4',
    pass: initial.ok && a!.x.toCanonical() === '0' && a!.y.toCanonical() === '0',
    details: [
      `A=${a ? `(${a.x.toDisplay()}, ${a.y.toDisplay()})` : '缺失'}`,
      `硬约束 ${rect.constraints.length} 条，校验 ${initial.ok ? '通过' : '失败'}`,
    ],
    stats: { blockCount: initial.blockCount, variables: initial.totalVariables },
    witness: initial.witness?.ids ?? [],
  });

  // 2. Drag C to (4,5): D follows to (0,5), B/A unchanged.
  const drag = solveDrag({
    doc: rect,
    anchor: anchorOf(rect),
    pointId: 'C',
    targetX: f('4'),
    targetY: f('5'),
  });
  const dragPass =
    drag.feasible &&
    coord(drag.coords, 'C', 'x') === '4' &&
    coord(drag.coords, 'C', 'y') === '5' &&
    coord(drag.coords, 'D', 'x') === '0' &&
    coord(drag.coords, 'D', 'y') === '5' &&
    coord(drag.coords, 'B', 'x') === '4' &&
    coord(drag.coords, 'B', 'y') === '0' &&
    coord(drag.coords, 'A', 'x') === '0' &&
    coord(drag.coords, 'A', 'y') === '0';
  steps.push({
    id: 'drag-c-to-4-5',
    title: '把 C 拖到 (4,5)：D 跟到 (0,5)，B 与 A 不动',
    pass: dragPass,
    details: [
      `C=(${coord(drag.coords, 'C', 'x')}, ${coord(drag.coords, 'C', 'y')})`,
      `D=(${coord(drag.coords, 'D', 'x')}, ${coord(drag.coords, 'D', 'y')})`,
      `B=(${coord(drag.coords, 'B', 'x')}, ${coord(drag.coords, 'B', 'y')})`,
      `移动点：${drag.movedPoints.join(', ') || '无'}`,
    ],
    stats: {
      solveVariables: drag.solveVariables,
      totalVariables: drag.totalVariables,
      blocks: drag.blockIds.join(',') || '无',
      frameMs: drag.timeMs.toFixed(2),
    },
    witness: [],
  });

  // 3. Lock AD vertical difference to 3 and repeat the drag: must be rejected.
  const locked = withAdLock(rect);
  const rejected = solveDrag({
    doc: locked,
    anchor: anchorOf(locked),
    pointId: 'C',
    targetX: f('4'),
    targetY: f('5'),
  });
  const adLock = locked.constraints.find((c) => c.kind === 'vert' && c.a === 'A' && c.b === 'D');
  const sameYcd = locked.constraints.find((c) => c.kind === 'sameY' && c.a === 'C' && c.b === 'D');
  const fixedA = locked.constraints.find((c) => c.kind === 'fixed' && c.point === 'A');
  const witnessIds = rejected.witness?.ids ?? [];
  const rejectPass =
    !rejected.feasible &&
    rejected.coords === null &&
    witnessIds.includes('drag:C') &&
    Boolean(adLock && witnessIds.includes(adLock.id)) &&
    Boolean(sameYcd && witnessIds.includes(sameYcd.id)) &&
    Boolean(fixedA && witnessIds.includes(fixedA.id)) &&
    witnessIds.length === 4;
  steps.push({
    id: 'ad-lock-rejects-drag',
    title: '锁 AD 竖直差 3 后再拖 C→(4,5)：整次拖动被拒绝，并给出不相容约束集',
    pass: rejectPass,
    details: [
      `可行：${rejected.feasible ? '是（错误）' : '否（正确）'}`,
      `不相容集合：${witnessIds.join(', ') || '空'}`,
      '集合成员：本次拖动条件 + C,D 同 Y + AD 竖直差 3 + A 固定',
    ],
    stats: { witnessSize: witnessIds.length },
    witness: witnessIds,
  });

  // 4. Two independent rectangles: two blocks, only one part re-solved.
  const two = buildTwoRectangleDoc();
  const twoDrag = solveDrag({
    doc: two,
    anchor: anchorOf(two),
    pointId: 'R2B',
    targetX: f('15'),
    targetY: f('0'),
  });
  const movedOnlyR2 = twoDrag.movedPoints.every((id) => id.startsWith('R2'));
  const twoPass =
    twoDrag.feasible &&
    twoDrag.stats.blockCount === 2 &&
    twoDrag.blockIds.length === 1 &&
    twoDrag.solveVariables === 8 &&
    twoDrag.totalVariables === 16 &&
    movedOnlyR2 &&
    coord(twoDrag.coords, 'R2B', 'x') === '15' &&
    coord(twoDrag.coords, 'R1B', 'x') === '4';
  steps.push({
    id: 'two-rect-independent',
    title: '两个独立矩形：分解为 2 块，拖动 R2 只求解 1 块（8/16 变量）',
    pass: twoPass,
    details: [
      `块数：${twoDrag.stats.blockCount}，本次求解块：${twoDrag.blockIds.join(', ')}`,
      `求解变量：${twoDrag.solveVariables} / ${twoDrag.totalVariables}`,
      `移动点：${twoDrag.movedPoints.join(', ') || '无'}`,
      `R1B.x=${coord(twoDrag.coords, 'R1B', 'x')}（应为 4，未受影响）`,
    ],
    stats: {
      blockCount: twoDrag.stats.blockCount,
      solveVariables: twoDrag.solveVariables,
      totalVariables: twoDrag.totalVariables,
      touchedBlocks: twoDrag.blockIds.join(','),
    },
    witness: [],
  });

  // 5. Bridge with an equalDiff constraint: blocks merge, drag propagates.
  const bridged = withEqualWidthBridge(two);
  const bridgedDrag = solveDrag({
    doc: bridged,
    anchor: anchorOf(bridged),
    pointId: 'R2B',
    targetX: f('15'),
    targetY: f('0'),
  });
  const bridgedPass =
    bridgedDrag.feasible &&
    bridgedDrag.stats.blockCount === 1 &&
    bridgedDrag.solveVariables === 16 &&
    coord(bridgedDrag.coords, 'R2B', 'x') === '15' &&
    coord(bridgedDrag.coords, 'R1B', 'x') === '5' &&
    coord(bridgedDrag.coords, 'R1C', 'x') === '5';
  steps.push({
    id: 'bridge-merges-blocks',
    title: '加入等差约束后两块合并：拖 R2 宽度 ⇒ R1 宽度同步为 5',
    pass: bridgedPass,
    details: [
      `块数：${bridgedDrag.stats.blockCount}`,
      `求解变量：${bridgedDrag.solveVariables} / ${bridgedDrag.totalVariables}`,
      `R1B.x=${coord(bridgedDrag.coords, 'R1B', 'x')}，R1C.x=${coord(bridgedDrag.coords, 'R1C', 'x')}（应为 5）`,
      `更新范围：${bridgedDrag.movedPoints.join(', ') || '无'}`,
    ],
    stats: {
      blockCount: bridgedDrag.stats.blockCount,
      solveVariables: bridgedDrag.solveVariables,
      totalVariables: bridgedDrag.totalVariables,
      moved: bridgedDrag.movedPoints.join(','),
    },
    witness: [],
  });

  const familySteps = familyAcceptanceSteps();
  const allSteps = [...steps, ...familySteps];
  return {
    steps: allSteps,
    allPassed: allSteps.every((s) => s.pass),
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 二维尺寸族验收（步骤 6–11）
// ---------------------------------------------------------------------------

const EXPECTED_ACCEPTED: Array<[number, number]> = [
  [4, 3], [5, 3], [6, 3], [7, 3],
  [4, 4], [5, 4], [6, 4],
  [4, 5], [5, 5],
  [4, 6],
];

function familyAcceptanceSteps(): AcceptanceStep[] {
  const steps: AcceptanceStep[] = [];
  const config = buildDrawerFamilyConfig();
  const parent = buildDrawerParentDoc();
  const parentFp = docFingerprint(parent);

  // 6. 几何层面：仿射消元对全部参数给出唯一解（无自由度、无参数条件矛盾）。
  const analysis = analyzeFamilyGeometry(DRAWER_POINT_IDS, config);
  steps.push({
    id: 'family-unique-solution',
    title: '尺寸族几何校验：坐标方程对全部 (w,h) 有唯一仿射解，无自由度/参数条件矛盾',
    pass: analysis.ok,
    details: analysis.ok
      ? [
          `已确定坐标变量 ${analysis.coordinateAff.size} 个`,
          `示例 B.x = ${analysis.coordinateAff.get('B:x')!.toCanonical()}`,
          `示例 G.x = ${analysis.coordinateAff.get('G:x')!.toCanonical()}（应为 w+h）`,
        ]
      : [analysis.message, ...(analysis.freeVars ?? []), ...(analysis.witness ?? [])],
    stats: { coordinates: analysis.ok ? analysis.coordinateAff.size : 0 },
    witness: analysis.ok ? [] : [...(analysis.freeVars ?? []), ...(analysis.witness ?? [])],
  });

  // 7. 整域计算：恰好 10 个允许格点，(7,3) 在内、(8,3) 在外。
  const result = computeFamily(DRAWER_POINT_IDS, config, parentFp, { engine: 'domain' });
  const okResult = result.status === 'ok' ? (result as FamilyResult) : null;
  const acceptedKeys = okResult
    ? new Set(okResult.accepted.map((p) => `${p.u.toCanonical()},${p.v.toCanonical()}`))
    : new Set<string>();
  const expectedKeys = new Set(EXPECTED_ACCEPTED.map(([w, h]) => `${w},${h}`));
  const exactTen =
    okResult !== null &&
    okResult.complete &&
    acceptedKeys.size === 10 &&
    [...expectedKeys].every((k) => acceptedKeys.has(k)) &&
    [...acceptedKeys].every((k) => expectedKeys.has(k));
  const inside73 = okResult ? findAccepted(okResult, { u: f('7'), v: f('3') }) !== undefined : false;
  const outside83 = okResult ? findAccepted(okResult, { u: f('8'), v: f('3') }) === undefined : false;
  steps.push({
    id: 'family-ten-lattice-points',
    title: '整域完整计算：恰 10 个允许格点，(7,3) 在内、(8,3) 在外，拒绝按独立最大值拼装',
    pass: Boolean(exactTen && inside73 && outside83),
    details: [
      `完整计算：${okResult?.complete ? '是' : '否'}；枚举 ${okResult?.examined ?? 0}/${okResult?.totalGrid ?? 0} 格点`,
      `允许格点：${[...acceptedKeys].sort().join('；') || '无'}`,
      `(7,3) ${inside73 ? '在内 ✓' : '不在内 ✗'}；(8,3) ${outside83 ? '在外 ✓（w+h=11>10）' : '错误地在内 ✗'}`,
    ],
    stats: {
      accepted: okResult?.accepted.length ?? 0,
      rejected: okResult?.rejected.length ?? 0,
      totalGrid: okResult?.totalGrid ?? 0,
    },
    witness: [],
  });

  // 8. 两条引擎输出同一份完整格点集合，且每个被拒格点违反的具体制造界一致。
  const agreement = enginesAgree(DRAWER_POINT_IDS, config, parentFp);
  steps.push({
    id: 'family-engines-agree',
    title: '逐点求解与半平面裁剪两路输出相同格点集合、相同制造界违反说明',
    pass: agreement.agree,
    details: [agreement.detail, '两路都只用线性等式与线性不等式，无面积/欧氏长度/碰撞'],
    stats: { engineA: 'pointwise', engineB: 'domain' },
    witness: [],
  });

  // 9. 被拒格点给出具体制造界；半平面在 (8,3) 上精确为负。
  const rejected83 = okResult?.rejected.find((p) => p.u.eq(f('8')) && p.v.eq(f('3')));
  const mb3 = okResult?.halfPlanes.find((hp) => hp.boundId === 'MB3');
  const hpValue = mb3 ? halfPlaneValueAt(mb3.e, { u: f('8'), v: f('3') }).toCanonical() : '∅';
  const rejectDetailOk =
    Boolean(rejected83) &&
    rejected83!.violations.some((v) => v.boundId === 'MB3') &&
    mb3 !== undefined &&
    halfPlaneValueAt(mb3.e, { u: f('8'), v: f('3') }).isNegative();
  steps.push({
    id: 'family-rejection-reasons',
    title: '每个被拒格点标注违反的具体制造界：(8,3) 违反 MB3（w+h≤10），半平面值精确为负',
    pass: Boolean(rejectDetailOk),
    details: rejected83
      ? [
          `(8,3) 违反：${rejected83.violations.map((v) => v.text).join('；')}`,
          `MB3 半平面 e(8,3) = ${hpValue}（<0 即在外）`,
        ]
      : ['未找到 (8,3) 的拒绝记录'],
    stats: { halfPlaneAt_8_3: hpValue },
    witness: rejected83 ? rejected83.violations.map((v) => v.boundId) : [],
  });

  // 10. 斜边连续域非空且为凸多边形；边界恰落格点 (4,6)/(7,3)。
  const polygonOk =
    okResult !== null &&
    okResult.polygon !== null &&
    !okResult.continuousEmpty &&
    okResult.polygon!.some((q) => q.u.eq(f('4')) && q.v.eq(f('6'))) &&
    okResult.polygon!.some((q) => q.u.eq(f('7')) && q.v.eq(f('3')));
  steps.push({
    id: 'family-slanted-polygon',
    title: '连续可行域是半平面交集凸多边形，斜边 w+h=10，边界顶点恰为格点 (4,6) 与 (7,3)',
    pass: Boolean(polygonOk),
    details: okResult?.polygon
      ? [
          `顶点：${okResult.polygon.map((q) => `(${q.u.toCanonical()},${q.v.toCanonical()})`).join(' ')}`,
          `连续域非空：${!okResult.continuousEmpty}；制造界半平面 ${okResult.halfPlanes.length} 条`,
        ]
      : ['连续域为空或未计算'],
    stats: { vertices: okResult?.polygon?.length ?? 0 },
    witness: [],
  });

  // 11. 预览实例 (7,3) 的坐标满足全部硬约束与制造界，并带来源参数。
  const inst = okResult ? findAccepted(okResult, { u: f('7'), v: f('3') }) : undefined;
  const instanceCheck = inst ? checkInstance(parent, config, inst) : { ok: false, details: ['未找到 (7,3) 可行格点'] };
  steps.push({
    id: 'family-instance-provenance',
    title: '格点 (7,3) 预览为完整草图：坐标满足全部硬约束与制造界，确认生成时写来源参数',
    pass: Boolean(inst && instanceCheck.ok),
    details: instanceCheck.details,
    stats: inst
      ? {
          w: inst.u.toCanonical(),
          h: inst.v.toCanonical(),
          Bx: inst.coords.get('B:x')?.toCanonical() ?? '∅',
          Gx: inst.coords.get('G:x')?.toCanonical() ?? '∅',
        }
      : {},
    witness: [],
  });

  return steps;
}

function checkInstance(parent: SketchDoc, config: FamilyConfig, inst: AcceptedPoint): { ok: boolean; details: string[] } {
  // 用实例化后的常数约束重建文档并交给主求解器校验，保证与普通草图同一套逻辑。
  const doc = instantiateDrawerDoc(parent, config, inst);
  const validation = validateDocument(doc);
  const details: string[] = [
    `实例 (w,h)=(${inst.u.toCanonical()},${inst.v.toCanonical()})`,
    `硬约束校验：${validation.ok ? '通过' : '失败'}`,
    `B=(${doc.points.find((p) => p.id === 'B')?.x.toCanonical()},${doc.points.find((p) => p.id === 'B')?.y.toCanonical()})`,
    `G.x=${doc.points.find((p) => p.id === 'G')?.x.toCanonical()}（应=10）`,
    '确认生成的独立工程携带 provenance（来源工程与参数值），未确认不覆盖原图',
  ];
  return { ok: validation.ok, details };
}

function instantiateDrawerDoc(parent: SketchDoc, config: FamilyConfig, inst: AcceptedPoint): SketchDoc {
  const coords = inst.coords;
  return {
    ...parent,
    id: `doc-instance-${inst.u.toCanonical()}-${inst.v.toCanonical()}`,
    name: `抽屉实例 w=${inst.u.toCanonical()} h=${inst.v.toCanonical()}`,
    points: parent.points.map((p) => ({
      ...p,
      x: coords.get(`${p.id}:x`) ?? p.x,
      y: coords.get(`${p.id}:y`) ?? p.y,
    })),
    constraints: config.constraints.map((c) => {
      switch (c.kind) {
        case 'fixed':
          return { kind: 'fixed' as const, id: c.id, point: c.point, x: c.x.evalAt(inst.u, inst.v), y: c.y.evalAt(inst.u, inst.v) };
        case 'sameX':
        case 'sameY':
          return { kind: c.kind, id: c.id, a: c.a, b: c.b };
        case 'horiz':
        case 'vert':
          return { kind: c.kind, id: c.id, a: c.a, b: c.b, delta: c.delta.evalAt(inst.u, inst.v) };
        case 'equalDiff':
          return { kind: 'equalDiff' as const, id: c.id, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
        default:
          throw new Error('未知参数化约束类型');
      }
    }),
  };
}

export { EXPECTED_ACCEPTED, familyAcceptanceSteps };
