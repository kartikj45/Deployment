export function getRemoteBranchUrl(
  repoUrl: string | undefined,
  provider: string | undefined,
  branch: string,
): string | null {
  if (!repoUrl || !branch || provider === 'LOCAL') return null;
  if (!repoUrl.startsWith('http://') && !repoUrl.startsWith('https://')) return null;

  const clean = repoUrl.replace(/\.git\/?$/, '').replace(/\/+$/, '');
  const encBranch = branch
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');

  if (provider === 'AZURE' || clean.includes('dev.azure.com') || clean.includes('visualstudio.com')) {
    return `${clean}?version=${encodeURIComponent(`GB${branch}`)}`;
  }
  if (provider === 'GITLAB' || clean.includes('gitlab.com')) {
    return `${clean}/-/tree/${encBranch}`;
  }
  if (provider === 'BITBUCKET' || clean.includes('bitbucket.org')) {
    return `${clean}/src/${encBranch}`;
  }
  // GitHub default
  return `${clean}/tree/${encBranch}`;
}
