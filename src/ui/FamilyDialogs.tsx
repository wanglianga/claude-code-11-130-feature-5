import * as React from 'react';
import { f } from '../core/fraction';
import { Axis } from '../core/model';
import { BoundKind, ManufacturingBound } from '../core/family';
import { Modal } from './dialogs';

/**
 * 制造界编辑对话框。制造限制统一表达为有向线性不等式：
 *   minStrip  最小边条宽：坐标(b,轴) − 坐标(a,轴) ≥ limit
 *   maxGap    最大间隙：  坐标(b,轴) − 坐标(a,轴) ≤ limit
 *   nonNeg    坐标非负：  坐标(a,轴) ≥ 0
 * 不提供面积、欧氏长度或碰撞等非线性条件。
 */
export interface BoundDialogProps {
  parent: { points: { id: string }[] };
  existing: ManufacturingBound | null;
  usedIds: Set<string>;
  onCancel: () => void;
  onSave: (bound: ManufacturingBound) => void;
  onDelete: (id: string) => void;
}

export function BoundDialog(props: BoundDialogProps) {
  const pointIds = props.parent.points.map((p) => p.id);
  const [id, setId] = React.useState(props.existing?.id ?? nextBoundId(props.usedIds));
  const [kind, setKind] = React.useState<BoundKind>(props.existing?.kind ?? 'minStrip');
  const [axis, setAxis] = React.useState<Axis>(props.existing?.axis ?? 'x');
  const [a, setA] = React.useState(props.existing?.a ?? pointIds[0] ?? '');
  const [b, setB] = React.useState(props.existing?.b ?? pointIds[1] ?? pointIds[0] ?? '');
  const [limit, setLimit] = React.useState(props.existing?.limit.toCanonical() ?? '1');
  const [note, setNote] = React.useState(props.existing?.note ?? '');
  const [error, setError] = React.useState<string | null>(null);

  const isNonNeg = kind === 'nonNeg';

  const save = () => {
    setError(null);
    if (!id.trim()) return setError('制造界编号不能为空');
    if (!a) return setError('请选择基准点');
    let limitFrac;
    try {
      limitFrac = f(isNonNeg ? '0' : limit);
    } catch {
      return setError(`界值「${limit}」不是合法有理数`);
    }
    if (!isNonNeg && limitFrac.isNegative()) return setError('边条宽/间隙界值必须是非负有理数');
    if (!isNonNeg && (!b || a === b)) return setError('边条宽/间隙界需要两个不同的点');
    props.onSave({
      id: id.trim(),
      kind,
      axis,
      a,
      ...(isNonNeg ? {} : { b }),
      limit: limitFrac,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  return (
    <Modal onClose={props.onCancel}>
      <header>
        <h3>{props.existing ? '编辑制造界' : '新增制造界'}</h3>
        <div className="tiny muted">制造限制统一为线性不等式；不引入面积、欧氏长度或碰撞。</div>
      </header>
      <div className="body">
        <label className="row tiny">
          编号
          <input style={{ width: 80 }} value={id} disabled={Boolean(props.existing)} onChange={(e) => setId(e.target.value)} />
        </label>
        <label className="row tiny">
          类型
          <select value={kind} onChange={(e) => setKind(e.target.value as BoundKind)}>
            <option value="minStrip">最小边条宽（有向差 ≥ 界值）</option>
            <option value="maxGap">最大间隙（有向差 ≤ 界值）</option>
            <option value="nonNeg">坐标非负（坐标 ≥ 0）</option>
          </select>
        </label>
        <label className="row tiny">
          坐标轴
          <select value={axis} onChange={(e) => setAxis(e.target.value as Axis)}>
            <option value="x">X 坐标差</option>
            <option value="y">Y 坐标差</option>
          </select>
        </label>
        <label className="row tiny">
          基准点 a
          <select value={a} onChange={(e) => setA(e.target.value)}>
            {pointIds.map((pid) => <option key={pid} value={pid}>{pid}</option>)}
          </select>
        </label>
        {!isNonNeg && (
          <>
            <label className="row tiny">
              终点 b（有向差 = b − a）
              <select value={b} onChange={(e) => setB(e.target.value)}>
                {pointIds.map((pid) => <option key={pid} value={pid}>{pid}</option>)}
              </select>
            </label>
            <label className="row tiny">
              界值（非负有理数）
              <input style={{ width: 110 }} value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
          </>
        )}
        <label className="row tiny">
          说明（可选）
          <input style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="hint-inline tiny">
          {isNonNeg
            ? `不等式：坐标 ${a}.${axis === 'x' ? 'X' : 'Y'} ≥ 0`
            : kind === 'minStrip'
              ? `不等式：${b}.${axis === 'x' ? 'X' : 'Y'} − ${a}.${axis === 'x' ? 'X' : 'Y'} ≥ ${limit || '?'}`
              : `不等式：${b}.${axis === 'x' ? 'X' : 'Y'} − ${a}.${axis === 'x' ? 'X' : 'Y'} ≤ ${limit || '?'}`}
        </div>
        {error && <div style={{ color: '#b91c1c' }}>{error}</div>}
      </div>
      <footer>
        {props.existing && (
          <button className="danger" onClick={() => props.onDelete(props.existing!.id)}>删除该制造界</button>
        )}
        <span style={{ flex: 1 }} />
        <button onClick={props.onCancel}>取消</button>
        <button className="primary" onClick={save}>{props.existing ? '保存' : '添加'}</button>
      </footer>
    </Modal>
  );
}

function nextBoundId(used: Set<string>): string {
  let i = 1;
  while (used.has(`MB${i}`)) i += 1;
  return `MB${i}`;
}
