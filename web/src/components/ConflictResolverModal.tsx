import React, { useState } from 'react';
import Editor from '@monaco-editor/react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { PromotionConflict } from '../types';

interface ConflictResolverModalProps {
  promotionKey: string;
  conflicts: PromotionConflict[];
  onClose: () => void;
  onSubmitResolutions: (resolutions: { conflictId: string; resolvedContent: string }[]) => Promise<void>;
}

export const ConflictResolverModal: React.FC<ConflictResolverModalProps> = ({
  promotionKey,
  conflicts,
  onClose,
  onSubmitResolutions,
}) => {
  const unresolved = conflicts.filter((c) => c.status === 'UNRESOLVED');
  const [selectedId, setSelectedId] = useState<string>(unresolved[0]?.id || conflicts[0]?.id || '');
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const c of conflicts) {
      map[c.id] = c.resolved_content ?? c.ours_content;
    }
    return map;
  });
  const [resolvedFlags, setResolvedFlags] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const c of conflicts) {
      map[c.id] = c.status === 'RESOLVED';
    }
    return map;
  });
  const [submitting, setSubmitting] = useState(false);

  const active = conflicts.find((c) => c.id === selectedId) || conflicts[0];
  if (!active) return null;

  const lang = active.file_path.endsWith('.xml')
    ? 'xml'
    : active.file_path.endsWith('.js')
      ? 'javascript'
      : active.file_path.endsWith('.json')
        ? 'json'
        : 'apex';

  const allMarked = conflicts.every((c) => resolvedFlags[c.id]);

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const payload = conflicts
        .filter((c) => c.status === 'UNRESOLVED')
        .map((c) => ({
          conflictId: c.id,
          resolvedContent: drafts[c.id] ?? c.ours_content,
        }));
      await onSubmitResolutions(payload);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#032D60]/50 p-4 backdrop-blur-[1px]">
      <div className="flex h-[90vh] w-full max-w-7xl flex-col overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded bg-[#FE9339] text-white">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#181818]">
                Odapoc Online Conflict Resolution — {promotionKey}
              </h2>
              <p className="text-xs text-[#706E6B]">
                Resolve conflicts directly on the Promotion Branch before computing the Salesforce delta package.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-[#706E6B] hover:bg-[#E5E5E5] hover:text-[#181818]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Left File List */}
          <div className="w-72 shrink-0 overflow-y-auto border-r border-[#DDDBDA] bg-[#FAFAFA] p-3">
            <div className="mb-2 text-xs font-bold uppercase tracking-wider text-[#706E6B]">
              Conflicted Files ({conflicts.length})
            </div>
            <div className="space-y-1.5">
              {conflicts.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs transition ${
                    c.id === active.id
                      ? 'bg-[#EEF4FF] font-semibold text-[#014486] ring-1 ring-[#0176D3]'
                      : 'text-[#181818] hover:bg-[#F3F3F3]'
                  }`}
                >
                  {resolvedFlags[c.id] ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E844A]" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[#FE9339]" />
                  )}
                  <span className="truncate font-mono">{c.file_path}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Right 3-pane Monaco */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E5E5] bg-white px-4 py-2.5">
              <span className="font-mono text-xs font-semibold text-[#014486]">{active.file_path}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setDrafts((d) => ({ ...d, [active.id]: active.ours_content }))}
                  className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1 text-xs font-semibold text-[#181818] hover:bg-[#F3F3F3]"
                >
                  Use Ours (Target / Earlier)
                </button>
                <button
                  onClick={() => setDrafts((d) => ({ ...d, [active.id]: active.theirs_content }))}
                  className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1 text-xs font-semibold text-[#181818] hover:bg-[#F3F3F3]"
                >
                  Use Theirs (Incoming Story)
                </button>
                <button
                  onClick={() => setResolvedFlags((f) => ({ ...f, [active.id]: true }))}
                  className={`rounded px-3 py-1 text-xs font-semibold ${
                    resolvedFlags[active.id]
                      ? 'bg-[#DEF9F3] text-[#2E844A] ring-1 ring-[#2E844A]/40'
                      : 'bg-[#2E844A] text-white hover:bg-[#226838]'
                  }`}
                >
                  {resolvedFlags[active.id] ? 'Marked Resolved ✓' : 'Mark Resolved'}
                </button>
              </div>
            </div>

            <div className="grid h-1/2 grid-cols-2 border-b border-[#DDDBDA]">
              <div className="flex flex-col border-r border-[#DDDBDA]">
                <div className="bg-[#EEF4FF] px-3 py-1 text-[11px] font-bold text-[#014486]">
                  OURS (Current Promotion Branch / Target Env)
                </div>
                <div className="min-h-0 flex-1">
                  <Editor
                    theme="vs"
                    language={lang}
                    value={active.ours_content}
                    options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }}
                  />
                </div>
              </div>
              <div className="flex flex-col">
                <div className="bg-[#FEF0DF] px-3 py-1 text-[11px] font-bold text-[#704300]">
                  THEIRS (Incoming Feature Branch)
                </div>
                <div className="min-h-0 flex-1">
                  <Editor
                    theme="vs"
                    language={lang}
                    value={active.theirs_content}
                    options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }}
                  />
                </div>
              </div>
            </div>

            <div className="flex h-1/2 flex-col">
              <div className="bg-[#DEF9F3] px-3 py-1 text-[11px] font-bold text-[#2E844A]">
                RESOLVED OUTPUT (Editable — committed to {promotionKey})
              </div>
              <div className="min-h-0 flex-1">
                <Editor
                  theme="vs"
                  language={lang}
                  value={drafts[active.id] ?? ''}
                  onChange={(val) => {
                    setDrafts((d) => ({ ...d, [active.id]: val ?? '' }));
                    setResolvedFlags((f) => ({ ...f, [active.id]: false }));
                  }}
                  options={{ minimap: { enabled: false }, fontSize: 12 }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3">
          <span className="text-xs text-[#706E6B]">
            Non-overlapping Profile, PermissionSet, and CustomLabel XML changes are auto-resolved before this view opens.
          </span>
          <div className="flex items-center gap-2.5">
            <button
              onClick={onClose}
              className="rounded border border-[#DDDBDA] bg-white px-4 py-2 text-xs font-semibold text-[#444444] hover:bg-[#FAFAFA]"
            >
              Cancel
            </button>
            <button
              disabled={!allMarked || submitting}
              onClick={handleSubmit}
              className="rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Committing & Resuming...' : 'Commit Resolutions & Resume Promotion'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
