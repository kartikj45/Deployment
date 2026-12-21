import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { trySemanticXmlMerge } from './xmlMerge.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runGit(
  cwd: string,
  args: string[],
  allowFail = false,
): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 25 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { stdout: stdout ?? '', stderr: stderr ?? '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    const result: GitExecResult = {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? '',
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
    if (!allowFail) {
      throw new Error(`git ${args.join(' ')} failed (${result.exitCode}): ${result.stderr || result.stdout}`);
    }
    return result;
  }
}

export function buildAuthenticatedRepoUrl(repoUrl: string, token?: string | null): string {
  if (!token) return repoUrl;
  if (repoUrl.startsWith('https://')) {
    const url = new URL(repoUrl);
    if (!url.username) {
      url.username = 'x-access-token';
    }
    url.password = token;
    return url.toString();
  }
  return repoUrl;
}

export async function ensureLocalMirrorRepo(
  repoUrl: string,
  localRepoPath: string,
  mainBranch: string,
  envBranches: string[],
  token?: string | null,
  log?: (msg: string) => void,
): Promise<void> {
  const authUrl = buildAuthenticatedRepoUrl(repoUrl, token);
  fs.mkdirSync(path.dirname(localRepoPath), { recursive: true });

  if (!fs.existsSync(path.join(localRepoPath, '.git'))) {
    log?.(`Cloning repository into ${localRepoPath}...`);
    await runGit(path.dirname(localRepoPath), ['clone', authUrl, localRepoPath]);
    await runGit(localRepoPath, ['config', 'user.name', 'Odapoc Bot']);
    await runGit(localRepoPath, ['config', 'user.email', 'odapoc@local.dev']);
  } else {
    await runGit(localRepoPath, ['remote', 'set-url', 'origin', authUrl]);
    log?.(`Fetching latest refs from origin...`);
    await runGit(localRepoPath, ['fetch', '--all', '--prune']);
  }

  // Ensure mainBranch exists locally and remotely
  const remoteHeads = await runGit(localRepoPath, ['ls-remote', '--heads', 'origin']);
  if (!remoteHeads.stdout.includes(`refs/heads/${mainBranch}`)) {
    log?.(`Initializing ${mainBranch} branch...`);
    await runGit(localRepoPath, ['checkout', '-B', mainBranch]);
    if (!fs.existsSync(path.join(localRepoPath, 'sfdx-project.json'))) {
      seedSampleSfdxProject(localRepoPath);
      await runGit(localRepoPath, ['add', '-A']);
      await runGit(localRepoPath, ['commit', '-m', 'chore: initialize SFDX project baseline']);
    }
    await runGit(localRepoPath, ['push', '-u', 'origin', mainBranch]);
  } else {
    await runGit(localRepoPath, ['checkout', mainBranch]);
    await runGit(localRepoPath, ['pull', 'origin', mainBranch]);
  }

  // Ensure environment branches exist
  for (const branch of envBranches) {
    const check = await runGit(
      localRepoPath,
      ['ls-remote', '--heads', 'origin', branch],
      true,
    );
    if (!check.stdout.trim()) {
      log?.(`Creating environment branch ${branch} from ${mainBranch}...`);
      await runGit(localRepoPath, ['checkout', '-B', branch, `origin/${mainBranch}`]);
      await runGit(localRepoPath, ['push', '-u', 'origin', branch]);
    }
  }
  await runGit(localRepoPath, ['checkout', '--detach'], true);
}

export async function createBareSampleRemote(
  bareRepoPath: string,
  workSeedPath: string,
  mainBranch = 'main',
  envBranches = ['env/dev1', 'env/dev2', 'env/int', 'env/uat'],
): Promise<void> {
  fs.mkdirSync(bareRepoPath, { recursive: true });
  await runGit(bareRepoPath, ['init', '--bare', '-b', mainBranch]);

  fs.mkdirSync(workSeedPath, { recursive: true });
  await runGit(workSeedPath, ['init', '-b', mainBranch]);
  await runGit(workSeedPath, ['config', 'user.name', 'Odapoc Bot']);
  await runGit(workSeedPath, ['config', 'user.email', 'odapoc@local.dev']);

  seedSampleSfdxProject(workSeedPath);
  await runGit(workSeedPath, ['add', '-A']);
  await runGit(workSeedPath, ['commit', '-m', 'Initial SFDX Production baseline']);
  await runGit(workSeedPath, ['remote', 'add', 'origin', bareRepoPath]);
  await runGit(workSeedPath, ['push', '-u', 'origin', mainBranch]);

  for (const branch of envBranches) {
    await runGit(workSeedPath, ['checkout', '-B', branch, mainBranch]);
    await runGit(workSeedPath, ['push', '-u', 'origin', branch]);
  }
  await runGit(workSeedPath, ['checkout', mainBranch]);
}

function seedSampleSfdxProject(repoDir: string): void {
  const sfdxProject = {
    packageDirectories: [{ path: 'force-app', default: true }],
    name: 'copado-git-sfdx-repo',
    namespace: '',
    sfdcLoginUrl: 'https://login.salesforce.com',
    sourceApiVersion: '62.0',
  };
  fs.writeFileSync(
    path.join(repoDir, 'sfdx-project.json'),
    JSON.stringify(sfdxProject, null, 2) + '\n',
  );

  const classesDir = path.join(repoDir, 'force-app', 'main', 'default', 'classes');
  const profilesDir = path.join(repoDir, 'force-app', 'main', 'default', 'profiles');
  const labelsDir = path.join(repoDir, 'force-app', 'main', 'default', 'labels');
  fs.mkdirSync(classesDir, { recursive: true });
  fs.mkdirSync(profilesDir, { recursive: true });
  fs.mkdirSync(labelsDir, { recursive: true });

  fs.writeFileSync(
    path.join(classesDir, 'AccountService.cls'),
    `public with sharing class AccountService {\n    public static String getTier(Account acc) {\n        return String.isBlank(acc.Industry) ? 'Standard' : 'Enterprise';\n    }\n}\n`,
  );
  fs.writeFileSync(
    path.join(classesDir, 'AccountService.cls-meta.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n`,
  );

  fs.writeFileSync(
    path.join(profilesDir, 'Admin.profile-meta.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<Profile xmlns="http://soap.sforce.com/2006/04/metadata">\n    <classAccesses>\n        <apexClass>AccountService</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n</Profile>\n`,
  );

  fs.writeFileSync(
    path.join(labelsDir, 'CustomLabels.labels-meta.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n    <labels>\n        <fullName>Welcome_Message</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>Welcome Message</shortDescription>\n        <value>Welcome to Salesforce</value>\n    </labels>\n</CustomLabels>\n`,
  );
}

export function safeRmDir(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  } catch {
    // Windows git/AV file locks on temp worktrees should not fail completed operations
  }
}

export async function withWorktree<T>(
  repoPath: string,
  worktreePath: string,
  startRef: string,
  newBranch: string | null,
  fn: (wtPath: string) => Promise<T>,
): Promise<T> {
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  if (fs.existsSync(worktreePath)) {
    await runGit(repoPath, ['worktree', 'remove', '--force', worktreePath], true);
    safeRmDir(worktreePath);
  }
  await runGit(repoPath, ['worktree', 'prune'], true);

  if (newBranch) {
    // Delete local branch if it lingered from a failed run
    await runGit(repoPath, ['branch', '-D', newBranch], true);
    await runGit(repoPath, ['worktree', 'add', '-b', newBranch, worktreePath, startRef]);
  } else {
    await runGit(repoPath, ['worktree', 'add', '--detach', worktreePath, startRef]);
  }

  await runGit(worktreePath, ['config', 'user.name', 'Odapoc Bot']);
  await runGit(worktreePath, ['config', 'user.email', 'odapoc@local.dev']);

  try {
    return await fn(worktreePath);
  } finally {
    await runGit(repoPath, ['worktree', 'remove', '--force', worktreePath], true);
    safeRmDir(worktreePath);
    await runGit(repoPath, ['worktree', 'prune'], true);
  }
}

export interface ConflictDetail {
  filePath: string;
  baseContent: string;
  oursContent: string;
  theirsContent: string;
}

export interface MergeStepOutcome {
  status: 'MERGED' | 'CONFLICT';
  conflicts: ConflictDetail[];
  autoResolvedFiles: string[];
  commitSha?: string;
}

/**
 * Merges `sourceBranchRef` (e.g. origin/feature/US-101) into the current HEAD of `worktreeDir`.
 * Runs Salesforce Semantic XML auto-resolution on conflicted XML files before surfacing remaining conflicts.
 */
export async function mergeWithSmartXmlResolution(
  worktreeDir: string,
  sourceBranchRef: string,
  commitMessage: string,
  log?: (msg: string) => void,
): Promise<MergeStepOutcome> {
  const mergeRes = await runGit(
    worktreeDir,
    ['merge', '--no-ff', '--no-commit', sourceBranchRef],
    true,
  );

  if (mergeRes.exitCode === 0) {
    // Check if there are staged changes or an active merge
    const status = await runGit(worktreeDir, ['status', '--porcelain']);
    if (status.stdout.trim() || fs.existsSync(path.join(worktreeDir, '.git', 'MERGE_HEAD'))) {
      await runGit(worktreeDir, ['commit', '--allow-empty', '-m', commitMessage]);
    }
    const sha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).stdout.trim();
    return { status: 'MERGED', conflicts: [], autoResolvedFiles: [], commitSha: sha };
  }

  // Merge had conflicts — inspect unmerged files
  const conflictedRes = await runGit(worktreeDir, ['diff', '--name-only', '--diff-filter=U']);
  const conflictedFiles = conflictedRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const remainingConflicts: ConflictDetail[] = [];
  const autoResolvedFiles: string[] = [];

  for (const filePath of conflictedFiles) {
    const baseRes = await runGit(worktreeDir, ['show', `:1:${filePath}`], true);
    const oursRes = await runGit(worktreeDir, ['show', `:2:${filePath}`], true);
    const theirsRes = await runGit(worktreeDir, ['show', `:3:${filePath}`], true);

    const baseContent = baseRes.exitCode === 0 ? baseRes.stdout : '';
    const oursContent = oursRes.exitCode === 0 ? oursRes.stdout : '';
    const theirsContent = theirsRes.exitCode === 0 ? theirsRes.stdout : '';

    // Try Salesforce Semantic XML Merge first
    const semantic = trySemanticXmlMerge(filePath, baseContent, oursContent, theirsContent);
    if (semantic.resolved && semantic.content !== undefined) {
      const fullPath = path.join(worktreeDir, filePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, semantic.content, 'utf8');
      await runGit(worktreeDir, ['add', filePath]);
      autoResolvedFiles.push(filePath);
      log?.(`Semantic XML auto-resolved conflict in ${filePath}`);
    } else {
      remainingConflicts.push({
        filePath,
        baseContent,
        oursContent,
        theirsContent,
      });
    }
  }

  if (remainingConflicts.length === 0) {
    await runGit(worktreeDir, ['commit', '-m', commitMessage]);
    const sha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).stdout.trim();
    return { status: 'MERGED', conflicts: [], autoResolvedFiles, commitSha: sha };
  }

  return {
    status: 'CONFLICT',
    conflicts: remainingConflicts,
    autoResolvedFiles,
  };
}

export async function getGitDiffSummary(
  repoPath: string,
  fromRef: string,
  toRef: string,
): Promise<{ status: string; filePath: string }[]> {
  const res = await runGit(repoPath, ['diff', '--name-status', `${fromRef}..${toRef}`], true);
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split(/\s+/);
      return { status, filePath: rest.join(' ') };
    });
}
