export {
  type DiffMode,
  type Anchor,
  type Draft,
  type HunkRow,
  type UnifiedRow,
  type Cell,
  type SplitViewRow,
  type ViewRow,
  lastLine,
  covers,
  sameAnchor,
  snippetOf,
  defaultAnchor,
  buildRows,
  modelFromActivity,
  countByFile,
} from '@pi-kit/protocol';
export * from './diff-viewer';
