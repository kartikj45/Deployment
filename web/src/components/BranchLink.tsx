import React from 'react';
import { ExternalLink, GitBranch } from 'lucide-react';
import { getRemoteBranchUrl } from '../utils/gitLinks';

interface BranchLinkProps {
  branch: string;
  gitRepoUrl?: string;
  gitProvider?: string;
  onOpenBranch: (branch: string) => void;
  showIcon?: boolean;
  className?: string;
}

export const BranchLink: React.FC<BranchLinkProps> = ({
  branch,
  gitRepoUrl,
  gitProvider,
  onOpenBranch,
  showIcon = true,
  className = '',
}) => {
  const remoteUrl = getRemoteBranchUrl(gitRepoUrl, gitProvider, branch);

  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenBranch(branch);
        }}
        className="inline-flex items-center gap-1 font-mono font-semibold text-[#0176D3] hover:underline"
        title={`Browse files & commits on ${branch}`}
      >
        {showIcon && <GitBranch className="h-3.5 w-3.5 shrink-0" />}
        <span className="truncate">{branch}</span>
      </button>
      {remoteUrl && (
        <a
          href={remoteUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="rounded p-0.5 text-[#706E6B] hover:bg-[#EEF4FF] hover:text-[#0176D3]"
          title={`Open ${branch} in ${gitProvider || 'Git Remote'}`}
        >
          <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </span>
  );
};
