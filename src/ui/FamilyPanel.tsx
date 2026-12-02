import * as React from 'react';
import { f } from '../core/fraction';
import { SketchDoc, findPoint } from '../core/model';
import {
  FamilyConfig,
  FamilyRejection,
  FamilyResult,
  LatticePoint,
  ManufacturingBound,
  boundLabel,
  computeFamily,
  deriveFamilyConfig,
  familyFingerprint,
  findAccepted,
  isRejected,
  paramSpec,
} from '../core/family';
import { Aff, affToDisplay, describeAffConstraint, parseAffine } from '../core/affine';
import { docFingerprint } from '../core/serialize';
import { parseFamilyConfig, serializeFamilyConfig } from '../core/familyIo';
import { buildInstanceDoc } from '../app/familyInstance';
import DomainMap from './DomainMap';
import { BoundDialog } from './FamilyDialogs';

export interface FamilyPanelProps {
  parent: SketchDoc;
  config: FamilyConfig | null;
  onConfigChange: (config: FamilyConfig) => void;
  onConfirmInstance: (doc: SketchDoc) => void;
  onNotify: (kind: 'info' | 'warn' | 'error' | 'success', text: string) => void;
}

type BudgetMode = 'full' | '50' | '100';

export function FamilyPanel(props: FamilyPanelProps) {
  const { parent, config } = props;
  const pointIds = React.useMemo(() => parent.points.map((p) => p.id), [parent]);
  const [engine, setEngine] = React.useState<'domain' | 'pointwise'>('domain');
  const [budgetMode, setBudgetMode] = React.useState<BudgetMode>('full');
  const [result, setResult] = React.useState<FamilyResult | null>(null);
  const [rejection, setRejection] = React.useState<FamilyRejection | null>(null);
  const [selected, setSelected] = React.useState<LatticePoint | null>(null);
  const [boundDialog, setBoundDialog] = React.useState<{ bound: ManufacturingBound | null } | null>(null);

  const parentFp = React.useMemo(() => docFingerprint(parent), [parent]);
  const expectedFp = React.useMemo(
    () => (config ? familyFingerprint(pointIds, config, parentFp) : ''),
    [config, pointIds, parentFp],
  );
  const stale = result !== null && result.fingerprint !== expectedFp;

  const runCompute = React.useCallback(() => {
    if (!config) {
      props.onNotify('warn', '请先载入尺寸族示例或导入尺寸族配置');
      return;
    }
    const budget = budgetMode === 'full' ? undefined : Number(budgetMode);
    // 传入父草图指纹；computeFamily 内部再与配置组合出族指纹，避免二次包装。
    const out = computeFamily(pointIds, config, parentFp, { engine, budget });
    if (out.status === 'rejected') {
      setRejection(out);
      setResult(null);
      props.onNotify('error', `尺寸族被拒绝：${out.message}`);
    } else {
      setResult(out);
      setRejection(null);
      setSelected(null);
      props.onNotify(
        'success',
        out.complete
          ? `整域计算完成：${out.accepted.length} 个可行格点 / 共 ${out.totalGrid} 格点`
          : `仅完成部分样本（${out.examined}/${out.totalGrid}）：保留已验证 ${out.accepted.length} 格点，不宣称全集`,
      );
    }
  }, [config, budgetMode, pointIds, parentFp, expectedFp, engine, props]);

  // 配置或父草图变化时清空已选格点（旧选择可能已失效）。
  React.useEffect(() => {
    setSelected(null);
  }, [expectedFp]);

  const acceptedPoint = result && selected ? findAccepted(result, selected) : undefined;
  const previewDoc = React.useMemo(() => {
    if (!config || !result || !acceptedPoint) return null;
    return buildInstanceDoc(parent, config, acceptedPoint, result, { id: parent.id, name: parent.name });
  }, [config, result, acceptedPoint, parent]);

  if (!config) {
    return (
      <section className="side-section family-panel">
        <h2>二维尺寸族工作区</h2>
        <div className="empty-note">
          尚未建立尺寸族。可把当前草图的常数约束派生为参数化配置（常数先保持不变，再在内联编辑器引入参数），
          或在「工程 → 抽屉尺寸族」载入完整示例，也可导入一份尺寸族配置 JSON。
        </div>
        <div className="row wrap">
          <button
            className="primary"
            onClick={() => {
              if (pointIds.length === 0) {
                props.onNotify('warn', '当前草图没有点，无法派生尺寸族');
                return;
              }
              props.onConfigChange(deriveFamilyConfig(parent.constraints));
              props.onNotify('success', '已从当前草图派生尺寸族配置：常数暂为定值，可在方程列表中改写为参数仿射式');
            }}
          >
            从当前草图派生
          </button>
          <ConfigImportButton pointIds={pointIds} onLoad={props.onConfigChange} onNotify={props.onNotify} />
        </div>
      </section>
    );
  }

  const paramNames: [string, string] = [config.params[0].name, config.params[1].name];

  return (
    <section className="side-section family-panel">
      <h2>二维尺寸族工作区</h2>

      <ParamEditor config={config} onChange={props.onConfigChange} />

      <div className="stack" style={{ marginTop: 8 }}>
        <div className="row wrap tiny">
          <label className="row tiny">
            引擎
            <select value={engine} onChange={(e) => setEngine(e.target.value as 'domain' | 'pointwise')}>
              <option value="domain">半平面裁剪（先消元）</option>
              <option value="pointwise">逐点枚举求解</option>
            </select>
          </label>
          <label className="row tiny">
            预算
            <select value={budgetMode} onChange={(e) => setBudgetMode(e.target.value as BudgetMode)}>
              <option value="full">整域完整枚举</option>
              <option value="50">仅前 50 格点（部分样本）</option>
              <option value="100">仅前 100 格点（部分样本）</option>
            </select>
          </label>
        </div>
        <div className="row">
          <button className="primary" onClick={runCompute}>计算参数域</button>
          <span className="tiny muted mono">{engine === 'domain' ? '消元→半平面→域内格点' : '逐格点重新求解坐标'}</span>
        </div>
        <div className="row wrap">
          <ConfigExportButton config={config} pointIds={pointIds} />
          <ConfigImportButton pointIds={pointIds} onLoad={props.onConfigChange} onNotify={props.onNotify} />
        </div>
      </div>

      {stale && (
        <div className="family-stale">
          步长、制造界或原草图方程已变化：当前显示的是<b>旧域</b>，已失效。请重新「计算参数域」。
        </div>
      )}

      {rejection && <RejectionBox rejection={rejection} />}

      {result && (
        <>
          <CompletionBadge result={result} />
          <DomainMap config={config} result={result} selected={selected} onSelect={setSelected} />

          <div className="family-summary tiny">
            <div>枚举 <b className="mono">{result.examined}</b>/<b className="mono">{result.totalGrid}</b> 格点；
              可行 <b style={{ color: '#047857' }}>{result.accepted.length}</b> ·
              被拒 <b style={{ color: '#b91c1c' }}>{result.rejected.length}</b>
            </div>
            <div>连续可行域：{result.continuousEmpty ? '空' : `凸多边形 ${result.polygon?.length ?? 0} 顶点`}；制造界半平面 {result.halfPlanes.length} 条</div>
          </div>

          <BoundaryChecks result={result} />

          {selected && (
            <SelectedInfo
              parent={parent}
              config={config}
              result={result}
              selected={selected}
              acceptedPoint={acceptedPoint}
              previewDoc={previewDoc}
              onConfirmInstance={props.onConfirmInstance}
              onNotify={props.onNotify}
            />
          )}
        </>
      )}

      <BoundsSection
        config={config}
        paramNames={paramNames}
        pointIds={pointIds}
        onChange={props.onConfigChange}
        onOpenDialog={(bound) => setBoundDialog({ bound })}
      />

      <AffineConstraints config={config} paramNames={paramNames} onChange={props.onConfigChange} coordinateAff={result?.coordinateAff ?? null} />

      {boundDialog && (
        <BoundDialog
          parent={parent}
          existing={boundDialog.bound}
          usedIds={new Set(config.bounds.map((b) => b.id))}
          onCancel={() => setBoundDialog(null)}
          onSave={(bound) => {
            const others = config.bounds.filter((b) => b.id !== bound.id);
            props.onConfigChange({ ...config, bounds: [...others, bound] });
            setBoundDialog(null);
          }}
          onDelete={(id) => {
            props.onConfigChange({ ...config, bounds: config.bounds.filter((b) => b.id !== id) });
            setBoundDialog(null);
          }}
        />
      )}
    </section>
  );
}

function CompletionBadge({ result }: { result: FamilyResult }) {
  return result.complete ? (
    <div className="family-complete">
      ✓ 整域计算完成：下列格点集合是<b>完整可行域</b>（非有效样本包围盒）。
    </div>
  ) : (
    <div className="family-partial">
      ⚠ 仅完成部分样本（{result.examined}/{result.totalGrid}）：已保留 {result.accepted.length} 个经验证格点，
      但<b>不宣称这是全集</b>；连续域多边形仍按全部制造界精确画出。
    </div>
  );
}

function RejectionBox({ rejection }: { rejection: FamilyRejection }) {
  return (
    <div className="family-reject">
      <div className="title">该尺寸族被明确拒绝</div>
      <div>{rejection.message}</div>
      {rejection.freeVars && rejection.freeVars.length > 0 && (
        <div className="tiny">仍自由的坐标：{rejection.freeVars.join('、')}</div>
      )}
      {rejection.witness && rejection.witness.length > 0 && (
        <div className="tiny mono">矛盾来源约束：{rejection.witness.join('、')}</div>
      )}
      {rejection.conditionalExpr && <div className="tiny mono">参数条件式：{rejection.conditionalExpr} = 0</div>}
    </div>
  );
}

function BoundaryChecks({ result }: { result: FamilyResult }) {
  const uName = result.paramNames[0];
  const vName = result.paramNames[1];
  const inside = findAccepted(result, { u: f('7'), v: f('3') });
  const outside = isRejected(result, { u: f('8'), v: f('3') });
  return (
    <div className="family-checks tiny">
      <div className={inside ? 'ok' : 'bad'}>(7,3) {inside ? '在域内 ✓' : '不在域内 ✗'}</div>
      <div className={outside ? 'ok' : 'bad'}>
        (8,3) {outside ? `在域外 ✓（违反 ${outside.violations.map((x) => x.boundId).join('、')}）` : '错误地在域内 ✗'}
      </div>
      <div className="muted">验收基准：{uName}≥4、{vName}≥3、{uName}+{vName}≤10，恰 10 个允许组合</div>
    </div>
  );
}

function SelectedInfo(props: {
  parent: SketchDoc;
  config: FamilyConfig;
  result: FamilyResult;
  selected: LatticePoint;
  acceptedPoint: ReturnType<typeof findAccepted>;
  previewDoc: SketchDoc | null;
  onConfirmInstance: (doc: SketchDoc) => void;
  onNotify: (kind: 'info' | 'warn' | 'error' | 'success', text: string) => void;
}) {
  const { result, selected, acceptedPoint, previewDoc } = props;
  if (!acceptedPoint) {
    const rej = isRejected(result, selected);
    return (
      <div className="family-selected">
        <div className="title">格点 ({selected.u.toCanonical()}, {selected.v.toCanonical()})</div>
        <div className="bad">该格点被拒，不能预览：</div>
        <ul className="tiny">
          {rej?.violations.map((v) => <li key={v.boundId}>{v.text}</li>)}
        </ul>
      </div>
    );
  }
  return (
    <div className="family-selected">
      <div className="title">
        预览格点 ({acceptedPoint.u.toCanonical()}, {acceptedPoint.v.toCanonical()})
        <span className="badge determined">已验证可行</span>
      </div>
      {previewDoc && <SketchPreview doc={previewDoc} />}
      <div className="tiny muted">预览在内存中生成，<b>不会覆盖</b>当前原图；只有确认后才生成独立工程。</div>
      <div className="row">
        <button
          className="primary"
          onClick={() => {
            if (previewDoc) {
              props.onConfirmInstance(previewDoc);
              props.onNotify('success', '已确认生成带来源参数的独立工程；预览期间从未改动父草图（父草图如需长期保留请先保存）');
            }
          }}
        >
          确认生成为独立工程
        </button>
      </div>
    </div>
  );
}

function BoundsSection(props: {
  config: FamilyConfig;
  paramNames: [string, string];
  pointIds: string[];
  onChange: (config: FamilyConfig) => void;
  onOpenDialog: (bound: ManufacturingBound | null) => void;
}) {
  void props.pointIds;
  return (
    <div style={{ marginTop: 10 }}>
      <h3 className="family-h3">线性制造界（不等式） <button className="small" onClick={() => props.onOpenDialog(null)}>新增制造界</button></h3>
      <div className="list" style={{ maxHeight: 200 }}>
        {props.config.bounds.map((b) => (
          <div key={b.id} className="item" onClick={() => props.onOpenDialog(b)} role="button">
            <span className="mono tiny" style={{ minWidth: 34, color: '#b45309', fontWeight: 700 }}>{b.id}</span>
            <span className="grow tiny">{boundLabel(b)}{b.note ? ` — ${b.note}` : ''}</span>
            <button className="small ghost danger" onClick={(e) => { e.stopPropagation(); props.onChange({ ...props.config, bounds: props.config.bounds.filter((x) => x.id !== b.id) }); }}>
              删除
            </button>
          </div>
        ))}
        {props.config.bounds.length === 0 && <div className="empty-note">暂无制造界。</div>}
      </div>
    </div>
  );
}

function AffineConstraints(props: {
  config: FamilyConfig;
  paramNames: [string, string];
  onChange: (config: FamilyConfig) => void;
  coordinateAff: Map<string, Aff> | null;
}) {
  const [editing, setEditing] = React.useState<string | null>(null);
  const affEntries = props.coordinateAff ? [...props.coordinateAff.entries()].sort((a, b) => a[0].localeCompare(b[0])) : [];
  return (
    <div style={{ marginTop: 10 }}>
      <h3 className="family-h3">参数化坐标方程（仿射常数）</h3>
      <div className="list" style={{ maxHeight: 220 }}>
        {props.config.constraints.map((c) => (
          <div key={c.id} className="item" onClick={() => setEditing(editing === c.id ? null : c.id)} role="button">
            <span className="mono tiny" style={{ minWidth: 38, color: '#1d4ed8', fontWeight: 700 }}>{c.id}</span>
            <span className="grow tiny">{describeAffConstraint(c, props.paramNames)}</span>
          </div>
        ))}
      </div>
      {editing && (
        <AffineEditor
          config={props.config}
          constraintId={editing}
          paramNames={props.paramNames}
          onCancel={() => setEditing(null)}
          onSave={(next) => {
            props.onChange({ ...props.config, constraints: props.config.constraints.map((c) => (c.id === next.id ? next : c)) });
            setEditing(null);
          }}
        />
      )}
      <div className="tiny muted" style={{ marginTop: 4 }}>
        坐标仿射式（消元结果）：
      </div>
      {affEntries.length === 0 ? (
        <div className="tiny muted" style={{ marginTop: 2 }}>计算参数域后显示每个坐标关于两参数的仿射式。</div>
      ) : (
        <div className="list" style={{ maxHeight: 170, marginTop: 3 }}>
          {affEntries.map(([key, aff]) => (
            <div key={key} className="item mono tiny">
              <span style={{ minWidth: 46 }}>{key}</span>
              <span className="grow">= {affToDisplay(aff, props.paramNames)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AffineEditor(props: {
  config: FamilyConfig;
  constraintId: string;
  paramNames: [string, string];
  onCancel: () => void;
  onSave: (c: FamilyConfig['constraints'][number]) => void;
}) {
  const target = props.config.constraints.find((c) => c.id === props.constraintId);
  const [texts, setTexts] = React.useState<Record<string, string>>({});
  if (!target) return null;
  const editable: Array<{ key: string; label: string; aff: Aff }> = [];
  if (target.kind === 'horiz' || target.kind === 'vert') {
    editable.push({ key: 'delta', label: '有向差', aff: target.delta });
  }
  if (target.kind === 'fixed') {
    editable.push({ key: 'x', label: '固定 X', aff: target.x });
    editable.push({ key: 'y', label: '固定 Y', aff: target.y });
  }
  if (editable.length === 0) {
    return <div className="hint-inline tiny">该约束类型没有可参数化的常数（同 X/同 Y/等差为齐次关系）。</div>;
  }
  const value = (key: string, aff: Aff) => texts[key] ?? affToDisplay(aff, props.paramNames).replaceAll(' ', '');
  const commit = () => {
    try {
      const parsed = Object.fromEntries(editable.map((e) => [e.key, parseAffine(value(e.key, e.aff), props.paramNames)]));
      let next = target;
      if ((target.kind === 'horiz' || target.kind === 'vert') && parsed.delta) {
        next = { ...target, delta: parsed.delta } as typeof target;
      }
      if (target.kind === 'fixed' && parsed.x && parsed.y) {
        next = { ...target, x: parsed.x, y: parsed.y } as typeof target;
      }
      props.onSave(next);
    } catch (err) {
      alert(`仿射表达式解析失败：${(err as Error).message}`);
    }
  };
  return (
    <div className="dim-editor" style={{ flexWrap: 'wrap' }}>
      {editable.map((e) => (
        <label key={e.key} className="row tiny">
          {e.label}
          <input style={{ width: 110 }} value={value(e.key, e.aff)} onChange={(ev) => setTexts((t) => ({ ...t, [e.key]: ev.target.value }))} />
        </label>
      ))}
      <button className="small primary" onClick={commit}>应用</button>
      <button className="small" onClick={props.onCancel}>取消</button>
    </div>
  );
}

function ParamEditor(props: { config: FamilyConfig; onChange: (config: FamilyConfig) => void }) {
  const { config } = props;
  const update = (index: 0 | 1, patch: Partial<{ name: string; min: string; max: string; step: string }>) => {
    const next: [typeof config.params[0], typeof config.params[1]] = [{ ...config.params[0] }, { ...config.params[1] }];
    try {
      next[index] = paramSpec(
        patch.name ?? next[index].name,
        patch.min ?? next[index].min.toCanonical(),
        patch.max ?? next[index].max.toCanonical(),
        patch.step ?? next[index].step.toCanonical(),
      );
      props.onChange({ ...config, params: next });
    } catch {
      // 非法输入期间不更新，保留上一合法值。
    }
  };
  return (
    <div className="stack">
      {config.params.map((spec, i) => (
        <div key={spec.name} className="param-row tiny">
          <input
            aria-label={`参数${i + 1}名称`}
            style={{ width: 44 }}
            value={spec.name}
            onChange={(e) => update(i as 0 | 1, { name: e.target.value })}
          />
          <label className="row tiny">min<input aria-label={`参数${i + 1}下界`} style={{ width: 52 }} value={spec.min.toCanonical()} onChange={(e) => update(i as 0 | 1, { min: e.target.value })} /></label>
          <label className="row tiny">max<input aria-label={`参数${i + 1}上界`} style={{ width: 52 }} value={spec.max.toCanonical()} onChange={(e) => update(i as 0 | 1, { max: e.target.value })} /></label>
          <label className="row tiny">步长<input aria-label={`参数${i + 1}步长`} style={{ width: 44 }} value={spec.step.toCanonical()} onChange={(e) => update(i as 0 | 1, { step: e.target.value })} /></label>
        </div>
      ))}
    </div>
  );
}

/** 只读草图预览（无拖动/编辑，避免污染主编辑器状态）。 */
export function SketchPreview({ doc }: { doc: SketchDoc }) {
  const W = 300;
  const H = 200;
  const PAD = 26;
  const xs = doc.points.map((p) => Number(p.x.n) / Number(p.x.d));
  const ys = doc.points.map((p) => Number(p.y.n) / Number(p.y.d));
  if (xs.length === 0) return <div className="empty-note">空草图</div>;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
  const px = (x: number) => PAD + (x - minX) * scale;
  const py = (y: number) => H - PAD - (y - minY) * scale;
  return (
    <svg className="sketch-preview" width={W} height={H} role="img" aria-label="格点草图预览">
      <rect x={0} y={0} width={W} height={H} fill="#fdfdfe" stroke="#d8dee9" />
      {doc.segments.map((s) => {
        const a = findPoint(doc, s.a);
        const b = findPoint(doc, s.b);
        if (!a || !b) return null;
        return (
          <line
            key={s.id}
            x1={px(Number(a.x.n) / Number(a.x.d))}
            y1={py(Number(a.y.n) / Number(a.y.d))}
            x2={px(Number(b.x.n) / Number(b.x.d))}
            y2={py(Number(b.y.n) / Number(b.y.d))}
            stroke="#0f172a"
            strokeWidth={2}
          />
        );
      })}
      {doc.points.map((p) => (
        <g key={p.id}>
          <circle cx={px(Number(p.x.n) / Number(p.x.d))} cy={py(Number(p.y.n) / Number(p.y.d))} r={3.5} fill="#dcfce7" stroke="#047857" strokeWidth={1.5} />
          <text x={px(Number(p.x.n) / Number(p.x.d)) + 5} y={py(Number(p.y.n) / Number(p.y.d)) - 5} fontSize={9.5} fill="#1e293b">{p.name}</text>
        </g>
      ))}
    </svg>
  );
}

function ConfigExportButton({ config, pointIds }: { config: FamilyConfig; pointIds: string[] }) {
  return (
    <button
      onClick={() => {
        const blob = new Blob([JSON.stringify(serializeFamilyConfig(config, pointIds, new Date().toISOString()), null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'family-config.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }}
    >
      导出族配置
    </button>
  );
}

function ConfigImportButton({
  pointIds,
  onLoad,
  onNotify,
}: {
  pointIds: string[];
  onLoad: (config: FamilyConfig) => void;
  onNotify: (kind: 'info' | 'warn' | 'error' | 'success', text: string) => void;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <button onClick={() => ref.current?.click()}>导入族配置</button>
      <input
        ref={ref}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            const parsed = parseFamilyConfig(JSON.parse(await file.text()));
            const missing = parsed.pointIds.filter((id) => !pointIds.includes(id));
            if (missing.length > 0) {
              onNotify('error', `配置引用了当前草图不存在的点：${missing.join('、')}`);
              return;
            }
            onLoad(parsed.config);
            onNotify('success', '已导入尺寸族配置，请重新计算参数域');
          } catch (err) {
            onNotify('error', `导入失败：${(err as Error).message}`);
          }
        }}
      />
    </>
  );
}
