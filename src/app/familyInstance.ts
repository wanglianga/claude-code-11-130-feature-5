import { SketchDoc } from '../core/model';
import {
  AcceptedPoint,
  DocProvenance,
  FamilyConfig,
  FamilyResult,
  instantiateConstraints,
} from '../core/family';

/**
 * 把一个已验证格点实例化为独立 SketchDoc。
 *
 * 关键纪律：生成全新 id 与 provenance，绝不修改父草图；调用方只有在用户
 * 明确“确认生成”后才把它载入编辑器，未确认的预览不会覆盖原图。
 */
export function buildInstanceDoc(
  parent: SketchDoc,
  config: FamilyConfig,
  point: AcceptedPoint,
  result: FamilyResult,
  source: { id: string; name: string },
): SketchDoc {
  const stamp = new Date().toISOString();
  const doc: SketchDoc = {
    ...parent,
    id: `doc-family-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
    name: `${parent.name} · ${result.paramNames[0]}=${point.u.toCanonical()} ${result.paramNames[1]}=${point.v.toCanonical()}`,
    points: parent.points.map((p) => ({
      ...p,
      x: point.coords.get(`${p.id}:x`) ?? p.x,
      y: point.coords.get(`${p.id}:y`) ?? p.y,
    })),
    segments: parent.segments.map((s) => ({ ...s })),
    constraints: instantiateConstraints(config, point),
    createdAt: stamp,
    updatedAt: stamp,
  };
  const provenance: DocProvenance = {
    kind: 'family-instance',
    sourceProjectId: source.id,
    sourceProjectName: source.name,
    paramNames: [result.paramNames[0], result.paramNames[1]],
    paramValues: [point.u.toCanonical(), point.v.toCanonical()],
    engine: result.engine,
    fingerprint: result.fingerprint,
    createdAt: stamp,
  };
  doc.provenance = provenance;
  return doc;
}
