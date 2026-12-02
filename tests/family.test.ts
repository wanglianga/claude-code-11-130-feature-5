import { describe, expect, it } from 'vitest';
import { f } from '../src/core/fraction';
import { Aff, parseAffine } from '../src/core/affine';
import {
  AcceptedPoint,
  FamilyConfig,
  FamilyRejection,
  FamilyResult,
  analyzeFamilyGeometry,
  computeFamily,
  deriveFamilyConfig,
  enginesAgree,
  familyFingerprint,
  findAccepted,
  gridPoints,
  instantiateConstraints,
  isRejected,
  latticePointsInPolygon,
  paramSpec,
} from '../src/core/family';
import {
  DRAWER_POINT_IDS,
  buildDrawerFamilyConfig,
  buildDrawerParentDoc,
} from '../src/core/scenarios';
import { parseFamilyConfig, serializeFamilyConfig } from '../src/core/familyIo';
import { SketchDoc } from '../src/core/model';
import { docFingerprint, serializeDoc, deserializeDoc } from '../src/core/serialize';
import { validateDocument } from '../src/core/solver';

const EXPECTED: Array<[number, number]> = [
  [4, 3], [5, 3], [6, 3], [7, 3],
  [4, 4], [5, 4], [6, 4],
  [4, 5], [5, 5],
  [4, 6],
];

function key(u: { toCanonical(): string }, v: { toCanonical(): string }): string {
  return `${u.toCanonical()},${v.toCanonical()}`;
}

function drawer(configOverride?: FamilyConfig): { config: FamilyConfig; fingerprint: string } {
  const config = configOverride ?? buildDrawerFamilyConfig();
  const parent = buildDrawerParentDoc();
  return { config, fingerprint: familyFingerprint(DRAWER_POINT_IDS, config, docFingerprint(parent)) };
}

function okResult(engine: 'pointwise' | 'domain' = 'domain', budget?: number): FamilyResult {
  const { config, fingerprint } = drawer();
  const r = computeFamily(DRAWER_POINT_IDS, config, fingerprint, { engine, budget });
  if (r.status !== 'ok') throw new Error(`预期成功却被拒绝: ${(r as FamilyRejection).message}`);
  return r;
}

describe('仿射表达式', () => {
  it('解析线性式并拒绝非线性项', () => {
    const a = parseAffine('w - 2', ['w', 'h']);
    expect(a.eq(new Aff(f('-2'), f('1'), f('0')))).toBe(true);
    const b = parseAffine('3/2 h + 1/4', ['w', 'h']);
    expect(b.eq(new Aff(f('1/4'), f('0'), f('3/2')))).toBe(true);
    expect(parseAffine('u+v').c1.toCanonical()).toBe('1');
    expect(() => parseAffine('u*v')).toThrow();
    expect(() => parseAffine('u^2')).toThrow();
  });

  it('在格点取值精确', () => {
    const a = parseAffine('w + h', ['w', 'h']);
    expect(a.evalAt(f('8'), f('3')).toCanonical()).toBe('11');
  });
});

describe('抽屉尺寸族整域计算', () => {
  it('格点总数为 21×21=441', () => {
    const { config } = drawer();
    expect(gridPoints(config)).toHaveLength(441);
  });

  it('几何层面对全部参数给出唯一仿射解', () => {
    const { config } = drawer();
    const analysis = analyzeFamilyGeometry(DRAWER_POINT_IDS, config);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;
    expect(analysis.coordinateAff.size).toBe(14);
    // B.x = w，G.x = w+h，F.y = h-1
    expect(analysis.coordinateAff.get('B:x')!.eq(Aff.ofParam(0))).toBe(true);
    expect(analysis.coordinateAff.get('G:x')!.eq(parseAffine('w+h', ['w', 'h']))).toBe(true);
    expect(analysis.coordinateAff.get('F:y')!.eq(parseAffine('h-1', ['w', 'h']))).toBe(true);
  });

  it('完整计算恰好得到 10 个允许格点', () => {
    const r = okResult('domain');
    expect(r.complete).toBe(true);
    expect(r.examined).toBe(441);
    expect(r.accepted).toHaveLength(10);
    const got = new Set(r.accepted.map((p) => key(p.u, p.v)));
    expect(got).toEqual(new Set(EXPECTED.map(([w, h]) => `${w},${h}`)));
  });

  it('(7,3) 在域内、(8,3) 在域外，不能按独立最大值拼装', () => {
    const r = okResult();
    expect(findAccepted(r, { u: f('7'), v: f('3') })).toBeDefined();
    expect(findAccepted(r, { u: f('8'), v: f('3') })).toBeUndefined();
    // 独立最大值 w=7、h=6 的组合 (7,6) 也必须在域外（w+h=13>10）。
    expect(findAccepted(r, { u: f('7'), v: f('6') })).toBeUndefined();
    // (8,3) 的拒绝原因必须具体指向 MB3（w+h≤10）。
    const rej = isRejected(r, { u: f('8'), v: f('3') })!;
    expect(rej.violations.some((v) => v.boundId === 'MB3')).toBe(true);
    expect(rej.violations.find((v) => v.boundId === 'MB3')!.actual.toCanonical()).toBe('11');
  });

  it('违反最小边条宽与坐标非负界时给出实际值', () => {
    const r = okResult();
    const tooNarrow = isRejected(r, { u: f('3'), v: f('3') })!;
    expect(tooNarrow.violations.some((v) => v.boundId === 'MB1')).toBe(true);
    // (1,3)：E.x = w-2 = -1，触发非负制造界。
    const negative = isRejected(r, { u: f('1'), v: f('3') })!;
    const mb4 = negative.violations.find((v) => v.boundId === 'MB4');
    expect(mb4).toBeDefined();
    expect(mb4!.actual.toCanonical()).toBe('-1');
  });

  it('斜边边界恰落在格点上：(4,6) 与 (7,3) 均被接受', () => {
    const r = okResult();
    for (const [w, h] of [
      [4, 6],
      [7, 3],
    ]) {
      const p = findAccepted(r, { u: f(w), v: f(h) })!;
      expect(p).toBeDefined();
      // 边界点上 w+h=10，G.x 必须精确等于 10。
      expect(p.coords.get('G:x')!.toCanonical()).toBe('10');
    }
  });

  it('连续可行域是含斜边的凸多边形且非空', () => {
    const r = okResult();
    expect(r.continuousEmpty).toBe(false);
    expect(r.polygon).not.toBeNull();
    const verts = new Set(r.polygon!.map((q) => key(q.u, q.v)));
    expect(verts.has('4,6')).toBe(true);
    expect(verts.has('7,3')).toBe(true);
    // 斜边上的所有顶点都满足 w+h=10。
    for (const q of r.polygon!) {
      expect(q.u.add(q.v).cmp(f('10')) <= 0).toBe(true);
    }
  });

  it('多边形内行枚举直接产生的格点与可行集合完全一致', () => {
    const { config } = drawer();
    const r = okResult('domain');
    const inside = latticePointsInPolygon(r.polygon!, config);
    const fromPoly = new Set(inside.map((p) => key(p.u, p.v)));
    const fromResult = new Set(r.accepted.map((p) => key(p.u, p.v)));
    expect(fromPoly).toEqual(fromResult);
    expect(inside).toHaveLength(10);
  });
});

describe('两条引擎等价性', () => {
  it('逐点求解与半平面裁剪给出同一份格点集合与违反制造界', () => {
    const { config, fingerprint } = drawer();
    const agreement = enginesAgree(DRAWER_POINT_IDS, config, fingerprint);
    expect(agreement.agree).toBe(true);

    const a = computeFamily(DRAWER_POINT_IDS, config, fingerprint, { engine: 'pointwise' }) as FamilyResult;
    const b = computeFamily(DRAWER_POINT_IDS, config, fingerprint, { engine: 'domain' }) as FamilyResult;
    expect(a.accepted.map((p) => key(p.u, p.v)).sort()).toEqual(b.accepted.map((p) => key(p.u, p.v)).sort());
    const ra = isRejected(a, { u: f('8'), v: f('3') })!;
    const rb = isRejected(b, { u: f('8'), v: f('3') })!;
    expect(ra.violations.map((v) => v.boundId)).toEqual(rb.violations.map((v) => v.boundId));
    expect(ra.violations.map((v) => v.text)).toEqual(rb.violations.map((v) => v.text));
  });

  it('两路在相同预算下都只报告已检查部分，不冒充全集', () => {
    const { config, fingerprint } = drawer();
    for (const engine of ['pointwise', 'domain'] as const) {
      const r = computeFamily(DRAWER_POINT_IDS, config, fingerprint, { engine, budget: 50 }) as FamilyResult;
      expect(r.complete).toBe(false);
      expect(r.examined).toBe(50);
      expect(r.accepted.length + r.rejected.length).toBe(50);
    }
  });
});

describe('无可行格点但连续域非空', () => {
  it('完整枚举零格点可行，连续多边形仍然非空', () => {
    const base = buildDrawerFamilyConfig();
    // 格点相对连续域错位：界把可行条带挤在格点之间的开区域里。
    const config: FamilyConfig = {
      ...base,
      params: [paramSpec('w', '4.5', '20', '1'), paramSpec('h', '3.5', '20', '1')],
      bounds: base.bounds.map((b) => {
        if (b.id === 'MB1') return { ...b, limit: f('4.6') };
        if (b.id === 'MB2') return { ...b, limit: f('3.6') };
        if (b.id === 'MB3') return { ...b, limit: f('8.3') };
        return b;
      }),
    };
    const parent = buildDrawerParentDoc();
    const fp = familyFingerprint(DRAWER_POINT_IDS, config, docFingerprint(parent));
    const r = computeFamily(DRAWER_POINT_IDS, config, fp) as FamilyResult;
    expect(r.status).toBe('ok');
    expect(r.complete).toBe(true);
    expect(r.accepted).toHaveLength(0);
    expect(r.continuousEmpty).toBe(false);
    expect(r.polygon).not.toBeNull();
    expect(r.polygon!.length).toBeGreaterThan(0);
  });
});

describe('整族拒绝：自由度与参数条件相容', () => {
  it('存在自由度时明确拒绝该族', () => {
    // 只有 A 固定，B 仅与 A 同 Y：B.x 无任何方程确定。
    const config: FamilyConfig = {
      params: [paramSpec('u', '0', '5', '1'), paramSpec('v', '0', '5', '1')],
      constraints: [
        { kind: 'fixed', id: 'X1', point: 'A', x: Aff.constant(f('0')), y: Aff.constant(f('0')) },
        { kind: 'sameY', id: 'X2', a: 'A', b: 'B' },
      ],
      bounds: [],
    };
    const analysis = analyzeFamilyGeometry(['A', 'B'], config);
    expect(analysis.ok).toBe(false);
    if (analysis.ok) return;
    expect(analysis.reason).toBe('freedom');
    expect(analysis.freeVars).toContain('B:x');
    const rejected = computeFamily(['A', 'B'], config, 'fp') as FamilyRejection;
    expect(rejected.status).toBe('rejected');
    expect(rejected.reason).toBe('freedom');
  });

  it('只在部分参数相容的方程先拒绝整族，并给出条件式', () => {
    // 同一点两次固定：0 = u-1，只在 u=1 时成立。
    const config: FamilyConfig = {
      params: [paramSpec('u', '0', '5', '1'), paramSpec('v', '0', '5', '1')],
      constraints: [
        { kind: 'fixed', id: 'X1', point: 'A', x: Aff.constant(f('0')), y: Aff.constant(f('0')) },
        { kind: 'fixed', id: 'X2', point: 'A', x: parseAffine('u - 1'), y: Aff.constant(f('0')) },
      ],
      bounds: [],
    };
    const analysis = analyzeFamilyGeometry(['A'], config);
    expect(analysis.ok).toBe(false);
    if (analysis.ok) return;
    expect(analysis.reason).toBe('incompatible');
    expect(analysis.conditionalExpr).toContain('Aff');
    const rejected = computeFamily(['A'], config, 'fp') as FamilyRejection;
    expect(rejected.reason).toBe('incompatible');
    expect(rejected.witness).toContain('X2');
  });
});

describe('失效指纹与重开', () => {
  it('改步长、制造界或方程后指纹改变', () => {
    const config = buildDrawerFamilyConfig();
    const parentFp = docFingerprint(buildDrawerParentDoc());
    const fingerprint = familyFingerprint(DRAWER_POINT_IDS, config, parentFp);
    const changedStep: FamilyConfig = {
      ...config,
      params: [paramSpec('w', '0', '20', '2'), config.params[1]],
    };
    const changedBound: FamilyConfig = {
      ...config,
      bounds: config.bounds.map((b) => (b.id === 'MB1' ? { ...b, limit: f('5') } : b)),
    };
    const changedEq: FamilyConfig = {
      ...config,
      constraints: config.constraints.map((c) =>
        c.id === 'FC6' ? { ...c, delta: Aff.constant(f('4')) } : c,
      ) as FamilyConfig['constraints'],
    };
    expect(familyFingerprint(DRAWER_POINT_IDS, changedStep, parentFp)).not.toBe(fingerprint);
    expect(familyFingerprint(DRAWER_POINT_IDS, changedBound, parentFp)).not.toBe(fingerprint);
    expect(familyFingerprint(DRAWER_POINT_IDS, changedEq, parentFp)).not.toBe(fingerprint);
  });

  it('配置序列化后重开，重算结果与指纹完全一致', () => {
    const config = buildDrawerFamilyConfig();
    const parent = buildDrawerParentDoc();
    const parentFp = docFingerprint(parent);
    const fingerprint = familyFingerprint(DRAWER_POINT_IDS, config, parentFp);
    const json = serializeFamilyConfig(config, DRAWER_POINT_IDS, new Date().toISOString());
    const parsed = parseFamilyConfig(JSON.parse(JSON.stringify(json)));
    expect(parsed.pointIds).toEqual(DRAWER_POINT_IDS);
    const fp2 = familyFingerprint(parsed.pointIds, parsed.config, parentFp);
    expect(fp2).toBe(fingerprint);
    const r1 = computeFamily(DRAWER_POINT_IDS, config, fingerprint) as FamilyResult;
    const r2 = computeFamily(parsed.pointIds, parsed.config, fp2) as FamilyResult;
    expect(r2.accepted.map((p) => key(p.u, p.v)).sort()).toEqual(r1.accepted.map((p) => key(p.u, p.v)).sort());
  });

  it('确认生成的实例工程携带 provenance，导出再导入后仍可追溯', () => {
    const r = okResult();
    const inst = findAccepted(r, { u: f('7'), v: f('3') })!;
    const parent = buildDrawerParentDoc();
    const constraints = instantiateConstraints(buildDrawerFamilyConfig(), inst);
    const doc: SketchDoc = {
      ...parent,
      id: 'doc-instance-test',
      name: '抽屉实例 7x3',
      points: parent.points.map((p) => ({
        ...p,
        x: inst.coords.get(`${p.id}:x`) ?? p.x,
        y: inst.coords.get(`${p.id}:y`) ?? p.y,
      })),
      constraints,
      provenance: {
        kind: 'family-instance',
        sourceProjectId: parent.id,
        sourceProjectName: parent.name,
        paramNames: ['w', 'h'],
        paramValues: ['7', '3'],
        engine: r.engine,
        fingerprint: r.fingerprint,
        createdAt: new Date().toISOString(),
      },
    };
    expect(validateDocument(doc).ok).toBe(true);
    const reopened = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(doc))));
    expect(reopened.provenance?.kind).toBe('family-instance');
    expect(reopened.provenance?.paramValues).toEqual(['7', '3']);
    expect(reopened.provenance?.sourceProjectId).toBe(parent.id);
  });
});

describe('从普通草图派生族配置', () => {
  it('常数约束先变为常数仿射式，引入参数后与手写配置等价', () => {
    const parent = buildDrawerParentDoc();
    const derived = deriveFamilyConfig(parent.constraints);
    expect(derived.bounds).toHaveLength(0);
    expect(derived.constraints).toHaveLength(parent.constraints.length);
    // 初始常数仿射式的参数系数为 0。
    const width = derived.constraints.find((c) => c.id === 'C6')!;
    expect(width.kind).toBe('horiz');
    if (width.kind === 'horiz') {
      expect(width.delta.c1.isZero() && width.delta.c2.isZero()).toBe(true);
      expect(width.delta.c0.toCanonical()).toBe('7');
    }
    // 把宽度常数改写为参数 w 后，几何仍对全部参数唯一可解。
    const parametrized: FamilyConfig = {
      ...derived,
      params: [paramSpec('w', '0', '20', '1'), paramSpec('h', '0', '20', '1')],
      constraints: derived.constraints.map((c) => {
        if (c.id === 'C6' && c.kind === 'horiz') return { ...c, delta: Aff.ofParam(0) };
        if (c.id === 'C7' && c.kind === 'vert') return { ...c, delta: Aff.ofParam(1) };
        return c;
      }) as FamilyConfig['constraints'],
      bounds: buildDrawerFamilyConfig().bounds,
    };
    const analysis = analyzeFamilyGeometry(parent.points.map((p) => p.id), parametrized);
    expect(analysis.ok).toBe(true);
  });
});

describe('格点实例化', () => {
  it('实例 (7,3) 的常数约束与坐标自洽', () => {
    const config = buildDrawerFamilyConfig();
    const r = okResult();
    const inst: AcceptedPoint = findAccepted(r, { u: f('7'), v: f('3') })!;
    const constraints = instantiateConstraints(config, inst);
    const horiz = constraints.find((c) => c.id === 'FC6')!;
    expect(horiz.kind).toBe('horiz');
    if (horiz.kind === 'horiz') expect(horiz.delta.toCanonical()).toBe('7');
    const g = constraints.find((c) => c.id === 'FC13')!;
    if (g.kind === 'horiz') expect(g.delta.toCanonical()).toBe('10');
    // 每个被接受格点的坐标都满足其制造界。
    for (const p of r.accepted) {
      for (const bound of config.bounds) {
        const va = p.coords.get(`${bound.a}:${bound.axis}`)!;
        if (bound.kind === 'nonNeg') {
          expect(va.isNegative()).toBe(false);
        } else {
          const vb = p.coords.get(`${bound.b!}:${bound.axis}`)!;
          const diff = vb.sub(va);
          if (bound.kind === 'minStrip') expect(diff.cmp(bound.limit) >= 0).toBe(true);
          else expect(diff.cmp(bound.limit) <= 0).toBe(true);
        }
      }
    }
  });
});
