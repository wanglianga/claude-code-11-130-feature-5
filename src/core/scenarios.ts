import { f } from './fraction';
import {
  Constraint,
  ConstraintDraft,
  SketchDoc,
  addConstraint,
  addPoint,
  addSegment,
  emptyDoc,
  nextConstraintId,
  nowIso,
} from './model';
import { solveDocument } from './solver';
import { Aff } from './affine';
import { FamilyConfig, ManufacturingBound, ParamSpec, paramSpec } from './family';

/**
 * Demo documents used by the UI and the acceptance tests. They are ordinary
 * documents — nothing about the solver is special-cased for them.
 */

function docWithPoints(name: string, defs: Array<{ id: string; x: string; y: string }>): SketchDoc {
  const base = emptyDoc(name);
  const doc: SketchDoc = {
    ...base,
    points: defs.map((d) => ({ id: d.id, name: d.id, x: f(d.x), y: f(d.y) })),
  };
  return doc;
}

function pushConstraint(doc: SketchDoc, constraint: ConstraintDraft): SketchDoc {
  const id = nextConstraintId(doc);
  return {
    ...doc,
    constraints: [...doc.constraints, { ...constraint, id } as Constraint],
    nextConstraint: doc.nextConstraint + 1,
    updatedAt: nowIso(),
  };
}

function pushSegment(doc: SketchDoc, a: string, b: string): SketchDoc {
  const id = `S${doc.nextSegment}`;
  return {
    ...doc,
    segments: [...doc.segments, { id, a, b }],
    nextSegment: doc.nextSegment + 1,
  };
}

/**
 * The acceptance rectangle: A=(0,0) B=(4,0) C=(4,3) D=(0,3), A fixed, all
 * four sides axis-aligned and AB's horizontal difference pinned to 4.
 * Deliberately leaves the rectangle height free until the user locks it.
 */
export function buildRectangleDoc(): SketchDoc {
  let doc = docWithPoints('验收矩形', [
    { id: 'A', x: '0', y: '0' },
    { id: 'B', x: '4', y: '0' },
    { id: 'C', x: '4', y: '3' },
    { id: 'D', x: '0', y: '3' },
  ]);
  doc = pushSegment(doc, 'A', 'B');
  doc = pushSegment(doc, 'B', 'C');
  doc = pushSegment(doc, 'C', 'D');
  doc = pushSegment(doc, 'D', 'A');
  doc = pushConstraint(doc, { kind: 'fixed', point: 'A', x: f('0'), y: f('0') });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: f('4') });
  return doc;
}

export interface RectSpec {
  prefix: string;
  originX: string;
  originY: string;
  width: string;
  height: string;
}

/**
 * Two fully constrained independent rectangles: block decomposition splits
 * them into two unrelated components until an equalDiff constraint bridges
 * them.
 */
export function buildTwoRectangleDoc(): SketchDoc {
  let doc = docWithPoints('双矩形', []);
  const specs: RectSpec[] = [
    { prefix: 'R1', originX: '0', originY: '0', width: '4', height: '3' },
    { prefix: 'R2', originX: '10', originY: '0', width: '2', height: '5' },
  ];
  for (const spec of specs) {
    const ids = [`${spec.prefix}A`, `${spec.prefix}B`, `${spec.prefix}C`, `${spec.prefix}D`];
    const coords: Array<[string, string]> = [
      [spec.originX, spec.originY],
      [f(spec.originX).add(f(spec.width)).toCanonical(), spec.originY],
      [
        f(spec.originX).add(f(spec.width)).toCanonical(),
        f(spec.originY).add(f(spec.height)).toCanonical(),
      ],
      [spec.originX, f(spec.originY).add(f(spec.height)).toCanonical()],
    ];
    ids.forEach((id, i) => {
      doc = {
        ...doc,
        points: [...doc.points, { id, name: id, x: f(coords[i][0]), y: f(coords[i][1]) }],
      };
    });
    for (let i = 0; i < 4; i += 1) doc = pushSegment(doc, ids[i], ids[(i + 1) % 4]);
    doc = pushConstraint(doc, { kind: 'fixed', point: ids[0], x: f(spec.originX), y: f(spec.originY) });
    doc = pushConstraint(doc, { kind: 'sameY', a: ids[0], b: ids[1] });
    doc = pushConstraint(doc, { kind: 'sameX', a: ids[1], b: ids[2] });
    doc = pushConstraint(doc, { kind: 'sameY', a: ids[2], b: ids[3] });
    doc = pushConstraint(doc, { kind: 'sameX', a: ids[3], b: ids[0] });
    // Height is locked; width stays free so a drag can visibly stretch a part
    // and (after the bridge) propagate into the other part.
    doc = pushConstraint(doc, { kind: 'vert', a: ids[0], b: ids[3], delta: f(spec.height) });
  }
  return doc;
}

/** Adds the acceptance "AD vertical difference = 3" lock to the rectangle. */
export function withAdLock(doc: SketchDoc): SketchDoc {
  return pushConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: f('3') });
}

/** Bridge the two rectangles: R1 width must equal R2 width. */
export function withEqualWidthBridge(doc: SketchDoc): SketchDoc {
  return pushConstraint(doc, {
    kind: 'equalDiff',
    axis: 'x',
    a: 'R1A',
    b: 'R1B',
    c: 'R2A',
    d: 'R2B',
  });
}

/** A free-form rectangle built by the demonstration "new rectangle" helper. */
export function buildFreeRectangle(originX: string, originY: string, width: string, height: string): SketchDoc {
  const w = f(width);
  const h = f(height);
  const ox = f(originX);
  const oy = f(originY);
  let doc = docWithPoints('新矩形', []);
  const ids = ['A', 'B', 'C', 'D'];
  const coords: Array<[string, string]> = [
    [ox.toCanonical(), oy.toCanonical()],
    [ox.add(w).toCanonical(), oy.toCanonical()],
    [ox.add(w).toCanonical(), oy.add(h).toCanonical()],
    [ox.toCanonical(), oy.add(h).toCanonical()],
  ];
  ids.forEach((id, i) => {
    doc = { ...doc, points: [...doc.points, { id, name: id, x: f(coords[i][0]), y: f(coords[i][1]) }] };
  });
  for (let i = 0; i < 4; i += 1) doc = pushSegment(doc, ids[i], ids[(i + 1) % 4]);
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: w });
  doc = pushConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: h });
  return doc;
}

export function settle(doc: SketchDoc): SketchDoc {
  return solveDocument(doc).doc;
}

// ---------------------------------------------------------------------------
// 二维尺寸族：抽屉面板（父草图 + 参数化配置）
//
// 面板外框 A-B-C-D（A 固定原点，AB=宽 w，AD=高 h）。边条为 L 形：底部凹点
// E=(w-2, 0) 向内收 2，竖边到 F=(w-2, h-1)。G 是制造测量参考点，坐标
// (w+h, 0)，用于把“安装总间隙 w+h ≤ 10”写成一条普通有向坐标差制造界
// （线性不等式），不引入面积、欧氏长度或碰撞等非线性条件。
// w<2 时 E.x 为负、h<1 时 F.y 为负，由坐标非负制造界拒绝。
// ---------------------------------------------------------------------------

export const DRAWER_POINT_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

/** 抽屉父草图：常数取默认可行尺寸 w=7、h=3 的一个具体实例。 */
export function buildDrawerParentDoc(): SketchDoc {
  let doc = docWithPoints('抽屉面板（尺寸族父草图）', [
    { id: 'A', x: '0', y: '0' },
    { id: 'B', x: '7', y: '0' },
    { id: 'C', x: '7', y: '3' },
    { id: 'D', x: '0', y: '3' },
    { id: 'E', x: '5', y: '0' },
    { id: 'F', x: '5', y: '2' },
    { id: 'G', x: '10', y: '0' },
  ]);
  for (const [a, b] of [
    ['A', 'B'],
    ['B', 'C'],
    ['C', 'D'],
    ['D', 'A'],
    ['B', 'E'],
    ['E', 'F'],
  ] as Array<[string, string]>) {
    doc = pushSegment(doc, a, b);
  }
  doc = pushConstraint(doc, { kind: 'fixed', point: 'A', x: f('0'), y: f('0') });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'B' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'B', b: 'C' });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'C', b: 'D' });
  doc = pushConstraint(doc, { kind: 'sameX', a: 'D', b: 'A' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'B', delta: f('7') });
  doc = pushConstraint(doc, { kind: 'vert', a: 'A', b: 'D', delta: f('3') });
  // E 在 B 左侧 2：B.x - E.x = 2。
  doc = pushConstraint(doc, { kind: 'horiz', a: 'E', b: 'B', delta: f('2') });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'B', b: 'E' });
  // E、F 同 x；F 比 C 低 1：C.y - F.y = 1，故 F.y = h-1。
  doc = pushConstraint(doc, { kind: 'sameX', a: 'E', b: 'F' });
  doc = pushConstraint(doc, { kind: 'vert', a: 'F', b: 'C', delta: f('1') });
  doc = pushConstraint(doc, { kind: 'sameY', a: 'A', b: 'G' });
  doc = pushConstraint(doc, { kind: 'horiz', a: 'A', b: 'G', delta: f('10') });
  return solveDocument(doc).doc;
}

const U = Aff.ofParam(0);
const V = Aff.ofParam(1);

/** 抽屉尺寸族：w、h 各取 [0,20]、步长 1；制造界把可用域裁成斜边多边形。 */
export function buildDrawerFamilyConfig(): FamilyConfig {
  const params: [ParamSpec, ParamSpec] = [
    paramSpec('w', '0', '20', '1'),
    paramSpec('h', '0', '20', '1'),
  ];
  const constraints = [
    { kind: 'fixed', id: 'FC1', point: 'A', x: Aff.constant(f('0')), y: Aff.constant(f('0')) },
    { kind: 'sameY', id: 'FC2', a: 'A', b: 'B' },
    { kind: 'sameX', id: 'FC3', a: 'B', b: 'C' },
    { kind: 'sameY', id: 'FC4', a: 'C', b: 'D' },
    { kind: 'sameX', id: 'FC5', a: 'D', b: 'A' },
    { kind: 'horiz', id: 'FC6', a: 'A', b: 'B', delta: U },
    { kind: 'vert', id: 'FC7', a: 'A', b: 'D', delta: V },
    { kind: 'horiz', id: 'FC8', a: 'E', b: 'B', delta: Aff.constant(f('2')) },
    { kind: 'sameY', id: 'FC9', a: 'B', b: 'E' },
    { kind: 'sameX', id: 'FC10', a: 'E', b: 'F' },
    { kind: 'vert', id: 'FC11', a: 'F', b: 'C', delta: Aff.constant(f('1')) },
    { kind: 'sameY', id: 'FC12', a: 'A', b: 'G' },
    { kind: 'horiz', id: 'FC13', a: 'A', b: 'G', delta: U.add(V) },
  ] as FamilyConfig['constraints'];
  const bounds: ManufacturingBound[] = [
    { id: 'MB1', kind: 'minStrip', axis: 'x', a: 'A', b: 'B', limit: f('4'), note: '最小边条宽：面板宽度 w 至少 4' },
    { id: 'MB2', kind: 'minStrip', axis: 'y', a: 'A', b: 'D', limit: f('3'), note: '最小边条宽：面板高度 h 至少 3' },
    { id: 'MB3', kind: 'maxGap', axis: 'x', a: 'A', b: 'G', limit: f('10'), note: '最大安装间隙：w+h 至多 10（斜边域）' },
    { id: 'MB4', kind: 'nonNeg', axis: 'x', a: 'E', limit: f('0'), note: '凹点 E 的 x=w-2 不得为负（w<2 时边条跑出面板）' },
    { id: 'MB5', kind: 'nonNeg', axis: 'y', a: 'F', limit: f('0'), note: '凹点 F 的 y=h-1 不得为负（h<1 时边条下沉）' },
  ];
  return { params, constraints, bounds };
}

export { addPoint, addSegment, addConstraint };
