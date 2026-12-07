// 公共 API 桶文件：便于测试与外部驱动以稳定路径引用工作台。
export * from './domain.mjs';
export * from './protocol.mjs';
export { Store, evidenceUid } from './store.mjs';
export { analyzeOrder, buildSignoffEvidenceManifest, computeSwapRecheck } from './analyze.mjs';
export { Workbench, findTier, findLine, DEFAULT_FIXTURE } from './workbench.mjs';
export { runShift, buildShiftOrder, ORDER_ID } from './scenario.mjs';
export { renderShiftReport } from './report.mjs';
