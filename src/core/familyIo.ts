import { Frac, f } from './fraction';
import { Aff, AffConstraint } from './affine';
import { FamilyConfig, ManufacturingBound, ParamSpec } from './family';

/**
 * 尺寸族工作区配置的 JSON 序列化。仿射系数与界值都以有理数字符串保存，
 * 重开后逐字段精确还原，再重新计算域——旧结果是否仍有效由指纹判定。
 */

export const FAMILY_FORMAT = 'parametric-family-config';
export const FAMILY_VERSION = 1;

interface AffJson {
  c0: string;
  c1: string;
  c2: string;
}

function affToJson(a: Aff): AffJson {
  return { c0: a.c0.toCanonical(), c1: a.c1.toCanonical(), c2: a.c2.toCanonical() };
}

function affFromJson(raw: unknown, field: string): Aff {
  if (!raw || typeof raw !== 'object') throw new Error(`仿射字段 ${field} 缺失`);
  const j = raw as AffJson;
  try {
    return new Aff(f(j.c0), f(j.c1), f(j.c2));
  } catch (err) {
    throw new Error(`仿射字段 ${field} 反序列化失败: ${(err as Error).message}`);
  }
}

function constraintToJson(c: AffConstraint): Record<string, unknown> {
  const base = { kind: c.kind, id: c.id };
  switch (c.kind) {
    case 'fixed':
      return { ...base, point: c.point, x: affToJson(c.x), y: affToJson(c.y) };
    case 'sameX':
    case 'sameY':
      return { ...base, a: c.a, b: c.b };
    case 'horiz':
    case 'vert':
      return { ...base, a: c.a, b: c.b, delta: affToJson(c.delta) };
    case 'equalDiff':
      return { ...base, axis: c.axis, a: c.a, b: c.b, c: c.c, d: c.d };
    default:
      return base;
  }
}

function constraintFromJson(raw: Record<string, unknown>): AffConstraint {
  const kind = str(raw.kind, 'constraint.kind');
  const id = str(raw.id, 'constraint.id');
  const str_ = (key: string) => str(raw[key], `${kind}.${key}`);
  switch (kind) {
    case 'fixed':
      return { kind, id, point: str_('point'), x: affFromJson(raw.x, 'fixed.x'), y: affFromJson(raw.y, 'fixed.y') };
    case 'sameX':
    case 'sameY':
      return { kind, id, a: str_('a'), b: str_('b') };
    case 'horiz':
    case 'vert':
      return { kind, id, a: str_('a'), b: str_('b'), delta: affFromJson(raw.delta, `${kind}.delta`) };
    case 'equalDiff': {
      const axis = str_('axis');
      if (axis !== 'x' && axis !== 'y') throw new Error('equalDiff.axis 必须是 x 或 y');
      return { kind, id, axis, a: str_('a'), b: str_('b'), c: str_('c'), d: str_('d') };
    }
    default:
      throw new Error(`未知参数化约束类型: ${kind}`);
  }
}

function boundToJson(b: ManufacturingBound): Record<string, unknown> {
  return {
    id: b.id,
    kind: b.kind,
    axis: b.axis,
    a: b.a,
    b: b.b ?? null,
    limit: b.limit.toCanonical(),
    note: b.note ?? '',
  };
}

function boundFromJson(raw: Record<string, unknown>): ManufacturingBound {
  const kind = str(raw.kind, 'bound.kind');
  if (kind !== 'minStrip' && kind !== 'maxGap' && kind !== 'nonNeg') {
    throw new Error(`未知制造界类型: ${kind}`);
  }
  const axis = str(raw.axis, 'bound.axis');
  if (axis !== 'x' && axis !== 'y') throw new Error('bound.axis 必须是 x 或 y');
  const bPoint = raw.b === null || raw.b === undefined ? undefined : str(raw.b, 'bound.b');
  if (kind !== 'nonNeg' && !bPoint) throw new Error('制造界缺少第二个点');
  const note = typeof raw.note === 'string' ? raw.note : undefined;
  return {
    id: str(raw.id, 'bound.id'),
    kind,
    axis,
    a: str(raw.a, 'bound.a'),
    b: bPoint,
    limit: f(str(raw.limit, 'bound.limit')),
    ...(note ? { note } : {}),
  };
}

function paramToJson(spec: ParamSpec): Record<string, string> {
  return { name: spec.name, min: spec.min.toCanonical(), max: spec.max.toCanonical(), step: spec.step.toCanonical() };
}

function paramFromJson(raw: unknown): ParamSpec {
  if (!raw || typeof raw !== 'object') throw new Error('参数规格缺失');
  const j = raw as Record<string, string>;
  const spec: ParamSpec = { name: str(j.name, 'param.name'), min: f(str(j.min, 'param.min')), max: f(str(j.max, 'param.max')), step: f(str(j.step, 'param.step')) };
  if (spec.step.isZero() || spec.step.isNegative()) throw new Error(`参数 ${spec.name} 步长必须为正`);
  return spec;
}

export interface SerializedFamilyConfig {
  format: string;
  version: number;
  params: [Record<string, string>, Record<string, string>];
  constraints: Record<string, unknown>[];
  bounds: Record<string, unknown>[];
  pointIds: string[];
  savedAt: string;
}

export function serializeFamilyConfig(
  config: FamilyConfig,
  pointIds: string[],
  savedAt: string,
): SerializedFamilyConfig {
  return {
    format: FAMILY_FORMAT,
    version: FAMILY_VERSION,
    params: [paramToJson(config.params[0]), paramToJson(config.params[1])],
    constraints: config.constraints.map(constraintToJson),
    bounds: config.bounds.map(boundToJson),
    pointIds: pointIds.slice(),
    savedAt,
  };
}

export function parseFamilyConfig(raw: unknown): { config: FamilyConfig; pointIds: string[] } {
  if (!raw || typeof raw !== 'object') throw new Error('尺寸族配置不是对象');
  const j = raw as SerializedFamilyConfig;
  if (j.format !== FAMILY_FORMAT) throw new Error('不是尺寸族配置文件');
  if (typeof j.version !== 'number' || j.version > FAMILY_VERSION) {
    throw new Error(`尺寸族配置版本 ${j.version} 高于支持的 ${FAMILY_VERSION}`);
  }
  if (!Array.isArray(j.params) || j.params.length !== 2) throw new Error('必须恰好有两个参数');
  if (!Array.isArray(j.constraints) || !Array.isArray(j.bounds) || !Array.isArray(j.pointIds)) {
    throw new Error('尺寸族配置缺少约束/制造界/点数组');
  }
  const config: FamilyConfig = {
    params: [paramFromJson(j.params[0]), paramFromJson(j.params[1])],
    constraints: j.constraints.map((c) => constraintFromJson(c as Record<string, unknown>)),
    bounds: j.bounds.map((b) => boundFromJson(b as Record<string, unknown>)),
  };
  return { config, pointIds: j.pointIds.map((id) => String(id)) };
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`字段 ${field} 缺失或不是字符串`);
  return value;
}

export { Frac };
