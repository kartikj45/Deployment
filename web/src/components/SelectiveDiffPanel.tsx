import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Editor } from '@monaco-editor/react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  FileDiff,
  X,
} from 'lucide-react';

export interface PreviewDiffFile {
  filePath: string;
  baseContent: string;
  orgContent: string;
}

interface DiffSegment {
  kind: 'same' | 'hunk';
  id: number;
  baseLines: string[];
  orgLines: string[];
  baseStartLine: number;
  orgStartLine: number;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

function computeDiffSegments(baseText: string, orgText: string): DiffSegment[] {
  const a = splitLines(baseText);
  const b = splitLines(orgText);

  if (baseText === orgText) {
    return a.length > 0
      ? [{ kind: 'same', id: 0, baseLines: a, orgLines: b, baseStartLine: 1, orgStartLine: 1 }]
      : [];
  }

  // Strip common prefix & suffix so LCS runs in <1ms even on large files
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const n = midA.length;
  const m = midB.length;

  const segments: DiffSegment[] = [];
  if (prefix > 0) {
    const pre = a.slice(0, prefix);
    segments.push({
      kind: 'same',
      id: 0,
      baseLines: pre,
      orgLines: pre,
      baseStartLine: 1,
      orgStartLine: 1,
    });
  }

  let hunkCounter = 1;
  if (n * m > 400_000) {
    segments.push({
      kind: 'hunk',
      id: hunkCounter++,
      baseLines: midA,
      orgLines: midB,
      baseStartLine: prefix + 1,
      orgStartLine: prefix + 1,
    });
  } else {
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) dp[i][j] = 1 + dp[i + 1][j + 1];
        else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    type Op = { type: 'same' | 'del' | 'add'; line: string; baseIdx: number; orgIdx: number };
    const ops: Op[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'same', line: midA[i], baseIdx: prefix + i + 1, orgIdx: prefix + j + 1 });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: midA[i], baseIdx: prefix + i + 1, orgIdx: prefix + j + 1 });
        i++;
      } else {
        ops.push({ type: 'add', line: midB[j], baseIdx: prefix + i + 1, orgIdx: prefix + j + 1 });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', line: midA[i], baseIdx: prefix + i + 1, orgIdx: prefix + m + 1 });
      i++;
    }
    while (j < m) {
      ops.push({ type: 'add', line: midB[j], baseIdx: prefix + n + 1, orgIdx: prefix + j + 1 });
      j++;
    }

    let idx = 0;
    while (idx < ops.length) {
      if (ops[idx].type === 'same') {
        const sameLines: string[] = [];
        const bStart = ops[idx].baseIdx;
        const oStart = ops[idx].orgIdx;
        while (idx < ops.length && ops[idx].type === 'same') {
          sameLines.push(ops[idx].line);
          idx++;
        }
        segments.push({
          kind: 'same',
          id: 0,
          baseLines: sameLines,
          orgLines: sameLines,
          baseStartLine: bStart,
          orgStartLine: oStart,
        });
      } else {
        const baseLines: string[] = [];
        const orgLines: string[] = [];
        const bStart = ops[idx].baseIdx;
        const oStart = ops[idx].orgIdx;
        while (idx < ops.length && ops[idx].type !== 'same') {
          if (ops[idx].type === 'del') baseLines.push(ops[idx].line);
          else orgLines.push(ops[idx].line);
          idx++;
        }
        segments.push({
          kind: 'hunk',
          id: hunkCounter++,
          baseLines,
          orgLines,
          baseStartLine: bStart,
          orgStartLine: oStart,
        });
      }
    }
  }

  if (suffix > 0) {
    const suf = a.slice(a.length - suffix);
    segments.push({
      kind: 'same',
      id: 0,
      baseLines: suf,
      orgLines: suf,
      baseStartLine: a.length - suffix + 1,
      orgStartLine: b.length - suffix + 1,
    });
  }

  return segments;
}

interface SelectiveDiffPanelProps {
  componentType: string;
  componentName: string;
  files: PreviewDiffFile[];
  existingOverrides?: Record<string, string>;
  onClose: () => void;
  onApplySelectiveFiles: (fileContents: Record<string, string>) => void;
}

export const SelectiveDiffPanel: React.FC<SelectiveDiffPanelProps> = ({
  componentType,
  componentName,
  files,
  existingOverrides,
  onClose,
  onApplySelectiveFiles,
}) => {
  const [activeFileIdx, setActiveFileIdx] = useState(0);
  const [editMode, setEditMode] = useState<'DIFF' | 'EDIT'>('DIFF');
  const [activeHunkCursor, setActiveHunkCursor] = useState(0);
  const [stageError, setStageError] = useState<string | null>(null);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const leftEditorRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rightEditorRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const monacoRef = useRef<any>(null);
  const [editorsReady, setEditorsReady] = useState(0);
  const syncingScrollRef = useRef(false);

  const segmentsByFile = useMemo(
    () => files.map((f) => computeDiffSegments(f.baseContent, f.orgContent)),
    [files],
  );

  const [includedHunksByFile, setIncludedHunksByFile] = useState<Record<string, Set<number>>>(() => {
    const init: Record<string, Set<number>> = {};
    files.forEach((f) => {
      init[f.filePath] = new Set();
    });
    return init;
  });

  const [manualDrafts, setManualDrafts] = useState<Record<string, string>>(() => ({
    ...(existingOverrides || {}),
  }));

  const activeFile = files[activeFileIdx];
  const activeSegments = segmentsByFile[activeFileIdx] || [];
  const activeHunks = activeSegments.filter((s) => s.kind === 'hunk');
  const activeIncluded = includedHunksByFile[activeFile?.filePath] || new Set<number>();

  const buildContentForFile = (file: PreviewDiffFile, segs: DiffSegment[], included: Set<number>): string => {
    if (manualDrafts[file.filePath] !== undefined) {
      return manualDrafts[file.filePath];
    }
    const out: string[] = [];
    for (const seg of segs) {
      if (seg.kind === 'same') {
        out.push(...seg.baseLines);
      } else {
        out.push(...(included.has(seg.id) ? seg.orgLines : seg.baseLines));
      }
    }
    return out.join('\n');
  };

  const stagedContent = activeFile
    ? buildContentForFile(activeFile, activeSegments, activeIncluded)
    : '';

  // Highlight changed lines in Left (green source changes) & Right (red target lines being removed/replaced, green once staged)
  useEffect(() => {
    const leftEd = leftEditorRef.current;
    const rightEd = rightEditorRef.current;
    const monaco = monacoRef.current;
    if (!leftEd || !rightEd || !monaco || !activeFile) return;

    const leftDecs: unknown[] = [];
    const rightDecs: unknown[] = [];
    let rightLineCursor = 1;

    for (const seg of activeSegments) {
      if (seg.kind === 'same') {
        rightLineCursor += seg.baseLines.length;
      } else {
        const included = activeIncluded.has(seg.id);
        if (seg.orgLines.length > 0) {
          leftDecs.push({
            range: new monaco.Range(
              seg.orgStartLine,
              1,
              seg.orgStartLine + seg.orgLines.length - 1,
              1,
            ),
            options: {
              isWholeLine: true,
              className: 'monaco-diff-source-green',
              linesDecorationsClassName: 'monaco-diff-source-gutter-green',
            },
          });
        }
        const rightSpan = included ? seg.orgLines.length : seg.baseLines.length;
        if (rightSpan > 0) {
          rightDecs.push({
            range: new monaco.Range(rightLineCursor, 1, rightLineCursor + rightSpan - 1, 1),
            options: {
              isWholeLine: true,
              className: included ? 'monaco-diff-source-green' : 'monaco-diff-target-red',
              linesDecorationsClassName: included
                ? 'monaco-diff-source-gutter-green'
                : 'monaco-diff-target-gutter-red',
            },
          });
        }
        rightLineCursor += rightSpan;
      }
    }

    try {
      leftEd._selectiveDecs = leftEd.deltaDecorations(leftEd._selectiveDecs || [], leftDecs);
      rightEd._selectiveDecs = rightEd.deltaDecorations(rightEd._selectiveDecs || [], rightDecs);
    } catch {
      // ignore if model unmounted
    }
  }, [activeFile, activeSegments, activeIncluded, stagedContent, editorsReady]);

  if (!activeFile) return null;

  const lang = activeFile.filePath.endsWith('.xml') || activeFile.filePath.endsWith('.object')
    ? 'xml'
    : activeFile.filePath.endsWith('.js')
      ? 'javascript'
      : activeFile.filePath.endsWith('.json')
        ? 'json'
        : 'apex';

  const setHunkIncluded = (hunkId: number, include: boolean) => {
    setStageError(null);
    setManualDrafts((d) => {
      const copy = { ...d };
      delete copy[activeFile.filePath];
      return copy;
    });
    setIncludedHunksByFile((prev) => {
      const nextSet = new Set(prev[activeFile.filePath] || []);
      if (include) nextSet.add(hunkId);
      else nextSet.delete(hunkId);
      return { ...prev, [activeFile.filePath]: nextSet };
    });
  };

  const setAllHunks = (includeAll: boolean) => {
    setStageError(null);
    setManualDrafts((d) => {
      const copy = { ...d };
      delete copy[activeFile.filePath];
      return copy;
    });
    setIncludedHunksByFile((prev) => ({
      ...prev,
      [activeFile.filePath]: includeAll
        ? new Set(activeHunks.map((h) => h.id))
        : new Set(),
    }));
  };

  const jumpToHunk = (index: number) => {
    if (activeHunks.length === 0) return;
    const wrapped = (index + activeHunks.length) % activeHunks.length;
    setActiveHunkCursor(wrapped);
    const hunk = activeHunks[wrapped];
    try {
      leftEditorRef.current?.revealLineInCenter(hunk.orgStartLine);
      rightEditorRef.current?.revealLineInCenter(hunk.baseStartLine);
    } catch {
      // ignore
    }
  };

  const handleStage = () => {
    const result: Record<string, string> = {};
    let anyDiffFromBase = false;
    files.forEach((f, idx) => {
      const content = buildContentForFile(
        f,
        segmentsByFile[idx],
        includedHunksByFile[f.filePath] || new Set(),
      );
      if (content !== f.baseContent) anyDiffFromBase = true;
      result[f.filePath] = content;
    });
    if (!anyDiffFromBase) {
      setStageError('Use the → arrows between the panels (or All ») to copy at least one change into Target / Selective Committed.');
      return;
    }
    onApplySelectiveFiles(result);
  };

  const currentHunk = activeHunks[activeHunkCursor];
  const currentHunkIncluded = currentHunk ? activeIncluded.has(currentHunk.id) : false;

  return (
    <div className="rounded-lg border-2 border-[#0176D3] bg-white shadow-lg">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E5E5] bg-[#EEF4FF] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded bg-[#0176D3] text-white">
            <FileDiff className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#181818]">
              Selective Diff — {componentType}: {componentName}
            </h3>
            <p className="text-[11px] text-[#444444]">
              Click the <strong>→</strong> / <strong>←</strong> arrows in the center divider to move changes from <strong>Source</strong> to <strong>Target / Selective Committed</strong>.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeHunks.length > 0 && (
            <div className="flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-1.5 py-0.5 text-xs">
              <button
                type="button"
                onClick={() => jumpToHunk(activeHunkCursor - 1)}
                className="rounded p-1 text-[#444444] hover:bg-[#F3F3F3]"
                title="Previous Change"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <span className="px-1 font-mono text-[11px] font-semibold text-[#181818]">
                Change {activeHunkCursor + 1}/{activeHunks.length}
              </span>
              <button
                type="button"
                onClick={() => jumpToHunk(activeHunkCursor + 1)}
                className="rounded p-1 text-[#444444] hover:bg-[#F3F3F3]"
                title="Next Change"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              {currentHunk && (
                <button
                  type="button"
                  onClick={() => setHunkIncluded(currentHunk.id, !currentHunkIncluded)}
                  className={`ml-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold ${
                    currentHunkIncluded
                      ? 'bg-[#FEDED8] text-[#BA0517] hover:bg-[#FBC9BF]'
                      : 'bg-[#DEF9F3] text-[#2E844A] hover:bg-[#C6F3E8]'
                  }`}
                >
                  {currentHunkIncluded ? (
                    <>
                      <ArrowLeft className="h-3 w-3" /> Revert
                    </>
                  ) : (
                    <>
                      Stage <ArrowRight className="h-3 w-3" />
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          <div className="flex rounded border border-[#DDDBDA] bg-white p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setEditMode('DIFF')}
              className={`rounded px-2.5 py-1 font-semibold ${
                editMode === 'DIFF' ? 'bg-[#0176D3] text-white' : 'text-[#444444]'
              }`}
            >
              Read-Only Target
            </button>
            <button
              type="button"
              onClick={() => setEditMode('EDIT')}
              className={`rounded px-2.5 py-1 font-semibold ${
                editMode === 'EDIT' ? 'bg-[#0176D3] text-white' : 'text-[#444444]'
              }`}
            >
              Edit Target
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-[#706E6B] hover:bg-white hover:text-[#181818]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* File tabs if multiple files retrieved */}
      {files.length > 1 && (
        <div className="flex gap-1 border-b border-[#E5E5E5] bg-[#FAFAFA] px-4 py-1.5 text-xs">
          {files.map((f, idx) => (
            <button
              key={f.filePath}
              type="button"
              onClick={() => {
                setActiveFileIdx(idx);
                setActiveHunkCursor(0);
              }}
              className={`rounded px-3 py-1 font-mono font-semibold ${
                idx === activeFileIdx
                  ? 'bg-white text-[#0176D3] shadow-2xs ring-1 ring-[#DDDBDA]'
                  : 'text-[#706E6B] hover:text-[#181818]'
              }`}
            >
              {f.filePath.split('/').pop()}
            </button>
          ))}
        </div>
      )}

      {/* 3-Column Split: LEFT (Source) | CENTER (Arrows) | RIGHT (Target / Selective Committed) */}
      <div className="flex h-[400px] flex-col border-b border-[#DDDBDA] lg:flex-row">
        {/* LEFT PANE: SOURCE (Dev Org Data) */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="truncate border-b border-[#E5E5E5] bg-[#F3F3F3] px-3 py-1.5 text-[11px] font-bold text-[#014486]">
            SOURCE (Dev Org Data): {activeFile.filePath}
          </div>
          <div className="min-h-0 flex-1">
            <Editor
              theme="vs"
              language={lang}
              value={activeFile.orgContent}
              onMount={(editor, monaco) => {
                leftEditorRef.current = editor;
                monacoRef.current = monaco;
                setEditorsReady((c) => c + 1);
                editor.onDidScrollChange((e: { scrollTop: number; scrollTopChanged: boolean }) => {
                  if (syncingScrollRef.current || !e.scrollTopChanged) return;
                  syncingScrollRef.current = true;
                  rightEditorRef.current?.setScrollTop(e.scrollTop);
                  syncingScrollRef.current = false;
                });
              }}
              options={{
                readOnly: true,
                minimap: { enabled: false },
                fontSize: 12,
                scrollBeyondLastLine: false,
              }}
            />
          </div>
        </div>

        {/* CENTER ARROW GUTTER (Directly between Source & Target) */}
        <div className="flex shrink-0 flex-col border-y border-[#DDDBDA] bg-[#F3F3F3] lg:w-40 lg:border-x lg:border-y-0">
          <div className="flex items-center justify-between gap-1 border-b border-[#E5E5E5] px-2 py-1.5">
            {activeHunks.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setAllHunks(false)}
                  className="inline-flex flex-1 items-center justify-center gap-0.5 rounded border border-[#DDDBDA] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#BA0517] hover:bg-[#FEDED8]/40"
                  title="Revert all changes (←)"
                >
                  <ChevronsLeft className="h-3 w-3" /> None
                </button>
                <button
                  type="button"
                  onClick={() => setAllHunks(true)}
                  className="inline-flex flex-1 items-center justify-center gap-0.5 rounded border border-[#2E844A]/40 bg-[#DEF9F3] px-1.5 py-0.5 text-[10px] font-bold text-[#2E844A] hover:bg-[#C6F3E8]"
                  title="Stage all changes (→)"
                >
                  All <ChevronsRight className="h-3 w-3" />
                </button>
              </>
            ) : (
              <span className="w-full text-center text-[10px] font-bold uppercase text-[#706E6B]">
                No Diff
              </span>
            )}
          </div>

          <div className="flex-1 divide-y divide-[#E5E5E5] overflow-y-auto">
            {activeHunks.length === 0 ? (
              <div className="p-3 text-center text-[11px] text-[#706E6B]">
                Matches <code className="font-mono">main</code>
              </div>
            ) : (
              activeHunks.map((h, idx) => {
                const included = activeIncluded.has(h.id);
                const isCursor = idx === activeHunkCursor;
                return (
                  <div
                    key={h.id}
                    onClick={() => jumpToHunk(idx)}
                    className={`flex cursor-pointer flex-col items-center gap-1.5 px-2 py-2.5 text-center transition ${
                      isCursor ? 'bg-[#EEF4FF]' : 'hover:bg-white'
                    }`}
                  >
                    <div className="text-[11px] font-bold text-[#181818]">
                      #{h.id} <span className="font-mono text-[10px] text-[#706E6B]">L{h.orgStartLine}</span>
                    </div>
                    <div className="font-mono text-[10px]">
                      <span className="text-[#2E844A]">+{h.orgLines.length}</span>{' '}
                      <span className="text-[#BA0517]">-{h.baseLines.length}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setHunkIncluded(h.id, false);
                        }}
                        className={`rounded border px-2 py-1 transition ${
                          !included
                            ? 'border-[#BA0517] bg-[#FEDED8] text-[#BA0517]'
                            : 'border-[#DDDBDA] bg-white text-[#706E6B] hover:border-[#BA0517] hover:text-[#BA0517]'
                        }`}
                        title="← Exclude / Revert to origin/main"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setHunkIncluded(h.id, true);
                        }}
                        className={`rounded border px-2 py-1 transition ${
                          included
                            ? 'border-[#2E844A] bg-[#DEF9F3] text-[#2E844A]'
                            : 'border-[#DDDBDA] bg-white text-[#706E6B] hover:border-[#2E844A] hover:text-[#2E844A]'
                        }`}
                        title="→ Move change from Source to Target / Selective Committed"
                      >
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT PANE: TARGET / SELECTIVE COMMITTED */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="truncate border-b border-[#E5E5E5] bg-[#F3F3F3] px-3 py-1.5 text-[11px] font-bold text-[#2E844A]">
            TARGET / SELECTIVE COMMITTED ({activeIncluded.size}/{activeHunks.length} staged)
          </div>
          <div className="min-h-0 flex-1">
            <Editor
              theme="vs"
              language={lang}
              value={stagedContent}
              onMount={(editor, monaco) => {
                rightEditorRef.current = editor;
                monacoRef.current = monaco;
                setEditorsReady((c) => c + 1);
                editor.onDidScrollChange((e: { scrollTop: number; scrollTopChanged: boolean }) => {
                  if (syncingScrollRef.current || !e.scrollTopChanged) return;
                  syncingScrollRef.current = true;
                  leftEditorRef.current?.setScrollTop(e.scrollTop);
                  syncingScrollRef.current = false;
                });
              }}
              onChange={(val) => {
                if (editMode === 'EDIT') {
                  setStageError(null);
                  setManualDrafts((d) => ({ ...d, [activeFile.filePath]: val ?? '' }));
                }
              }}
              options={{
                readOnly: editMode !== 'EDIT',
                minimap: { enabled: false },
                fontSize: 12,
                scrollBeyondLastLine: false,
              }}
            />
          </div>
        </div>
      </div>

      {/* Footer */}
      {stageError && (
        <div className="border-t border-[#BA0517]/30 bg-[#FEDED8] px-4 py-2 text-xs font-semibold text-[#BA0517]">
          {stageError}
        </div>
      )}
      <div className="flex items-center justify-between bg-[#F3F3F3] px-4 py-2.5">
        <span className="text-xs text-[#706E6B]">
          Click <strong>→</strong> in the center gutter to copy changes from <strong>Source (Left)</strong> into <strong>Target / Selective Committed (Right)</strong>.
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#DDDBDA] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#444444]"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleStage}
            className="rounded bg-[#2E844A] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#226838]"
          >
            Stage Selected Changes for Commit
          </button>
        </div>
      </div>
    </div>
  );
};
