import fs from 'node:fs';
import path from 'node:path';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { getDataDir, getDb, newId } from '../db/schema.js';
import { decryptSecret } from '../db/crypto.js';
import {
  buildAuthenticatedRepoUrl,
  mergeWithSmartXmlResolution,
  runGit,
  safeRmDir,
  withWorktree,
} from '../git/gitEngine.js';
import { generateDeltaPackage } from '../salesforce/deltaPackager.js';
import {
  deployDeltaZipToOrg,
  OrgRecord,
  retrieveMetadataToSfdxDir,
} from '../salesforce/sfClient.js';
import { JobContext } from '../jobs/jobRunner.js';

interface PipelineRow {
  id: string;
  name: string;
  git_provider: string;
  git_repo_url: string;
  local_repo_path: string;
  encrypted_git_token: string | null;
  main_branch: string;
  source_dir: string;
}

interface EnvRow {
  id: string;
  pipeline_id: string;
  name: string;
  org_id: string | null;
  git_branch: string;
  env_type: string;
}

interface StoryRow {
  id: string;
  pipeline_id: string;
  story_key: string;
  title: string;
  environment_id: string;
  feature_branch: string;
  base_commit_sha?: string | null;
  status: string;
}

interface PromotionRow {
  id: string;
  pipeline_id: string;
  promotion_key: string;
  name: string;
  source_env_id: string;
  target_env_id: string;
  promotion_branch: string;
  is_back_promotion: number;
  test_level: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests' | 'RunAllTestsInOrg';
  check_only: number;
  status: string;
}

function getPipeline(pipelineId: string): PipelineRow {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM pipelines WHERE id = ?`).get(pipelineId) as PipelineRow | undefined;
  if (!row) throw new Error(`Pipeline ${pipelineId} not found`);
  return row;
}

function getEnv(envId: string): EnvRow {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM environments WHERE id = ?`).get(envId) as EnvRow | undefined;
  if (!row) throw new Error(`Environment ${envId} not found`);
  return row;
}

function getOrg(orgId: string | null): OrgRecord {
  if (!orgId) throw new Error('Environment has no Salesforce Org attached');
  const db = getDb();
  const row = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(orgId) as OrgRecord | undefined;
  if (!row) throw new Error(`Org ${orgId} not found`);
  return row;
}

async function fetchRepoOrigin(pipeline: PipelineRow): Promise<void> {
  const token = decryptSecret(pipeline.encrypted_git_token);
  const authUrl = buildAuthenticatedRepoUrl(pipeline.git_repo_url, token);
  await runGit(pipeline.local_repo_path, ['remote', 'set-url', 'origin', authUrl]);
  await runGit(pipeline.local_repo_path, ['checkout', '--detach'], true);
  await runGit(pipeline.local_repo_path, ['fetch', '--all', '--prune']);
}

export interface CommitStoryInput {
  storyId: string;
  commitMessage: string;
  recreateBranch?: boolean;
  commitAction?: 'ADD' | 'MODIFY' | 'SELECTIVE_COMMIT';
  retrieveComponents?: { type: string; fullName: string }[];
  destructiveComponents?: { type: string; fullName: string }[];
  fileChanges?: { filePath: string; content?: string; action: 'ADD' | 'MODIFY' | 'DELETE' | 'SELECTIVE_COMMIT'; metadataType?: string; apiName?: string }[];
}

export async function executeCommitUserStory(
  input: CommitStoryInput,
  ctx: JobContext,
): Promise<{ commitSha: string; featureBranch: string; filesCommitted: number }> {
  const db = getDb();
  const story = db.prepare(`SELECT * FROM user_stories WHERE id = ?`).get(input.storyId) as StoryRow | undefined;
  if (!story) throw new Error(`User story ${input.storyId} not found`);

  const pipeline = getPipeline(story.pipeline_id);
  const env = getEnv(story.environment_id);
  await fetchRepoOrigin(pipeline);

  const remoteBranchExists = await runGit(
    pipeline.local_repo_path,
    ['ls-remote', '--heads', 'origin', story.feature_branch],
    true,
  );
  const startRef =
    !input.recreateBranch && remoteBranchExists.stdout.trim()
      ? `origin/${story.feature_branch}`
      : `origin/${pipeline.main_branch}`;

  ctx.log(
    `${input.recreateBranch ? 'Re-creating' : 'Branching/updating'} ${story.feature_branch} from ${startRef} (Production baseline rule)...`,
  );

  const worktreeDir = path.join(getDataDir(), 'worktrees', `commit-${story.id}-${Date.now()}`);
  let committedFilesCount = 0;

  const commitSha = await withWorktree(
    pipeline.local_repo_path,
    worktreeDir,
    startRef,
    null,
    async (wt) => {
      const baseSha = (await runGit(wt, ['rev-parse', `origin/${pipeline.main_branch}`])).stdout.trim();
      const recordedItems: { metadataType: string; apiName: string; filePath: string; action: string }[] = [];

      // 1. Live Salesforce Retrieve if components selected and org is not DEMO
      if (input.retrieveComponents && input.retrieveComponents.length > 0 && env.org_id) {
        const org = getOrg(env.org_id);
        if (org.auth_method !== 'DEMO') {
          const retrievedFiles = await retrieveMetadataToSfdxDir(
            org,
            input.retrieveComponents,
            wt,
            ctx.log,
          );
          committedFilesCount += retrievedFiles.length;
          for (const comp of input.retrieveComponents) {
            let matchedPath = retrievedFiles[0] || 'force-app/main/default';
            if (comp.type === 'CustomField' && comp.fullName.includes('.')) {
              const [objName, fieldName] = comp.fullName.split('.');
              matchedPath =
                retrievedFiles.find(
                  (f) => f.endsWith(`/objects/${objName}.object`) || f.endsWith(`/fields/${fieldName}.field-meta.xml`),
                ) || matchedPath;
            } else {
              const memberBase = comp.fullName.includes('/') ? comp.fullName.split('/').pop()! : comp.fullName;
              matchedPath =
                retrievedFiles.find((f) => path.basename(f).startsWith(memberBase)) || matchedPath;
            }
            let defaultAction = input.commitAction;
            if (!defaultAction || defaultAction === 'ADD') {
              const existsInMain = await runGit(wt, ['cat-file', '-e', `origin/${pipeline.main_branch}:${matchedPath}`], true);
              defaultAction = existsInMain.exitCode === 0 ? 'MODIFY' : 'ADD';
            }
            recordedItems.push({
              metadataType: comp.type,
              apiName: comp.fullName,
              filePath: matchedPath,
              action: defaultAction,
            });
          }
        }
      }

      // 2. Apply Copado Destructive Changes (Delete metadata components)
      if (input.destructiveComponents && input.destructiveComponents.length > 0) {
        const destFile = path.join(wt, '.copado', 'destructive-changes.json');
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        let existingList: { metadataType: string; member: string }[] = [];
        if (fs.existsSync(destFile)) {
          try {
            existingList = JSON.parse(fs.readFileSync(destFile, 'utf8'));
          } catch {
            existingList = [];
          }
        }
        const dedupMap = new Map(existingList.map((d) => [`${d.metadataType}:${d.member}`, d]));

        for (const dc of input.destructiveComponents) {
          dedupMap.set(`${dc.type}:${dc.fullName}`, { metadataType: dc.type, member: dc.fullName });
          committedFilesCount++;
          recordedItems.push({
            metadataType: dc.type,
            apiName: dc.fullName,
            filePath: '.copado/destructive-changes.json',
            action: 'DELETE',
          });

          // Remove from SFDX files if present in Git
          if (dc.type === 'CustomField' && dc.fullName.includes('.')) {
            const [objName, fieldName] = dc.fullName.split('.');
            const fieldFile = path.join(wt, 'force-app', 'main', 'default', 'objects', objName, 'fields', `${fieldName}.field-meta.xml`);
            if (fs.existsSync(fieldFile)) {
              await runGit(wt, ['rm', '-f', path.relative(wt, fieldFile).replace(/\\/g, '/')], true);
            }
            const objFile = path.join(wt, 'force-app', 'main', 'default', 'objects', `${objName}.object`);
            if (fs.existsSync(objFile)) {
              try {
                const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
                const parsed = parser.parse(fs.readFileSync(objFile, 'utf8')) as { CustomObject?: Record<string, unknown> };
                if (parsed.CustomObject && parsed.CustomObject.fields) {
                  const arr = Array.isArray(parsed.CustomObject.fields)
                    ? parsed.CustomObject.fields
                    : [parsed.CustomObject.fields];
                  const remaining = arr.filter((f: { fullName?: string }) => f?.fullName !== fieldName);
                  if (remaining.length === 0) {
                    delete parsed.CustomObject.fields;
                  } else {
                    parsed.CustomObject.fields = remaining;
                  }
                  const nonAttrKeys = Object.keys(parsed.CustomObject).filter((k) => !k.startsWith('@_'));
                  if (nonAttrKeys.length === 0) {
                    await runGit(wt, ['rm', '-f', path.relative(wt, objFile).replace(/\\/g, '/')], true);
                  } else {
                    const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', format: true, indentBy: '    ' });
                    fs.writeFileSync(objFile, `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(parsed)}`, 'utf8');
                  }
                }
              } catch {
                // ignore XML parse error
              }
            }
          } else if (dc.type === 'ApexClass') {
            const cls = `force-app/main/default/classes/${dc.fullName}.cls`;
            if (fs.existsSync(path.join(wt, cls))) await runGit(wt, ['rm', '-f', cls], true);
            if (fs.existsSync(path.join(wt, `${cls}-meta.xml`))) await runGit(wt, ['rm', '-f', `${cls}-meta.xml`], true);
          } else if (dc.type === 'ApexTrigger') {
            const trg = `force-app/main/default/triggers/${dc.fullName}.trigger`;
            if (fs.existsSync(path.join(wt, trg))) await runGit(wt, ['rm', '-f', trg], true);
            if (fs.existsSync(path.join(wt, `${trg}-meta.xml`))) await runGit(wt, ['rm', '-f', `${trg}-meta.xml`], true);
          } else if (dc.type === 'Flow') {
            const flw = `force-app/main/default/flows/${dc.fullName}.flow-meta.xml`;
            if (fs.existsSync(path.join(wt, flw))) await runGit(wt, ['rm', '-f', flw], true);
          }
        }

        fs.writeFileSync(destFile, JSON.stringify(Array.from(dedupMap.values()), null, 2) + '\n', 'utf8');
        ctx.log(`Recorded ${input.destructiveComponents.length} destructive component(s) for deletion.`);
      }

      // 3. Apply explicit file changes / deletions
      if (input.fileChanges && input.fileChanges.length > 0) {
        for (const ch of input.fileChanges) {
          const normRel = ch.filePath.replace(/\\/g, '/').replace(/^\/+/, '');
          const abs = path.join(wt, normRel);
          if (ch.action === 'DELETE') {
            if (fs.existsSync(abs)) {
              await runGit(wt, ['rm', '-f', normRel]);
              committedFilesCount++;
              recordedItems.push({
                metadataType: ch.metadataType || 'Metadata',
                apiName: ch.apiName || path.basename(normRel),
                filePath: normRel,
                action: 'DELETE',
              });
            }
          } else {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, ch.content ?? '', 'utf8');
            committedFilesCount++;
            recordedItems.push({
              metadataType: ch.metadataType || 'Metadata',
              apiName: ch.apiName || path.basename(normRel),
              filePath: normRel,
              action: ch.action,
            });
          }
        }
      }

      await runGit(wt, ['add', '-A']);
      const statusRes = await runGit(wt, ['status', '--porcelain']);
      if (!statusRes.stdout.trim()) {
        throw new Error(
          'No metadata changes detected vs origin/main (selected component matches main identically). To delete it from the target org, use the "Destructive Changes (Delete)" tab.',
        );
      }

      await runGit(wt, ['commit', '-m', `${story.story_key}: ${input.commitMessage}`]);
      const sha = (await runGit(wt, ['rev-parse', 'HEAD'])).stdout.trim();
      ctx.log(`Pushing ${story.feature_branch} (${sha.slice(0, 7)}) to origin...`);
      await runGit(
        wt,
        input.recreateBranch
          ? ['push', '-u', 'origin', `HEAD:refs/heads/${story.feature_branch}`, '--force']
          : ['push', '-u', 'origin', `HEAD:refs/heads/${story.feature_branch}`],
      );

      const now = new Date().toISOString();
      if (input.recreateBranch) {
        db.prepare(`DELETE FROM user_story_metadata WHERE user_story_id = ?`).run(story.id);
      }
      db.prepare(
        `UPDATE user_stories SET base_commit_sha = ?, latest_commit_sha = ?, status = 'READY', updated_at = ? WHERE id = ?`,
      ).run(input.recreateBranch ? baseSha : (story.base_commit_sha || baseSha), sha, now, story.id);

      for (const item of recordedItems) {
        db.prepare(
          `INSERT INTO user_story_metadata (id, user_story_id, metadata_type, api_name, file_path, action, commit_sha, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          newId('usm'),
          story.id,
          item.metadataType,
          item.apiName,
          item.filePath,
          item.action,
          sha,
          now,
        );
      }

      return sha;
    },
  );

  return { commitSha, featureBranch: story.feature_branch, filesCommitted: committedFilesCount };
}

function getPromotionWorktreeDir(promotionId: string): string {
  return path.join(getDataDir(), 'worktrees', `promo-${promotionId}`);
}

export async function executeBuildPromotionBranch(
  promotionId: string,
  ctx: JobContext,
): Promise<{ waitingConflict: boolean; status: string; conflictsCount: number }> {
  const db = getDb();
  const promo = db.prepare(`SELECT * FROM promotions WHERE id = ?`).get(promotionId) as PromotionRow | undefined;
  if (!promo) throw new Error(`Promotion ${promotionId} not found`);

  const pipeline = getPipeline(promo.pipeline_id);
  const targetEnv = getEnv(promo.target_env_id);
  await fetchRepoOrigin(pipeline);

  const worktreeDir = getPromotionWorktreeDir(promo.id);
  // Create fresh worktree from origin/<targetEnv.git_branch>
  if (fs.existsSync(worktreeDir)) {
    await runGit(pipeline.local_repo_path, ['worktree', 'remove', '--force', worktreeDir], true);
    safeRmDir(worktreeDir);
  }
  await runGit(pipeline.local_repo_path, ['worktree', 'prune'], true);
  await runGit(pipeline.local_repo_path, ['branch', '-D', promo.promotion_branch], true);

  ctx.log(`Creating promotion branch ${promo.promotion_branch} from origin/${targetEnv.git_branch}...`);
  await runGit(pipeline.local_repo_path, [
    'worktree',
    'add',
    '-b',
    promo.promotion_branch,
    worktreeDir,
    `origin/${targetEnv.git_branch}`,
  ]);
  await runGit(worktreeDir, ['config', 'user.name', 'Odapoc Bot']);
  await runGit(worktreeDir, ['config', 'user.email', 'odapoc@local.dev']);

  const baseSha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).stdout.trim();
  db.prepare(`UPDATE promotions SET base_commit_sha = ?, status = 'MERGING', updated_at = ? WHERE id = ?`).run(
    baseSha,
    new Date().toISOString(),
    promo.id,
  );
  // Clear prior conflicts & reset story statuses
  db.prepare(`DELETE FROM promotion_conflicts WHERE promotion_id = ?`).run(promo.id);
  db.prepare(`UPDATE promotion_stories SET merge_status = 'PENDING' WHERE promotion_id = ?`).run(promo.id);

  return continueMergingPromotionStories(promo.id, ctx);
}

export async function continueMergingPromotionStories(
  promotionId: string,
  ctx: JobContext,
): Promise<{ waitingConflict: boolean; status: string; conflictsCount: number }> {
  const db = getDb();
  const promo = db.prepare(`SELECT * FROM promotions WHERE id = ?`).get(promotionId) as unknown as PromotionRow;
  const pipeline = getPipeline(promo.pipeline_id);
  const targetEnv = getEnv(promo.target_env_id);
  const worktreeDir = getPromotionWorktreeDir(promo.id);

  const stories = db
    .prepare(
      `SELECT ps.id as ps_id, ps.merge_order, ps.merge_status, us.*
       FROM promotion_stories ps
       JOIN user_stories us ON us.id = ps.user_story_id
       WHERE ps.promotion_id = ?
       ORDER BY ps.merge_order ASC`,
    )
    .all(promo.id) as unknown as (StoryRow & { ps_id: string; merge_order: number; merge_status: string })[];

  for (const st of stories) {
    if (st.merge_status === 'MERGED') continue;

    ctx.log(`Merging ${st.story_key} (${st.feature_branch}) into ${promo.promotion_branch}...`);
    const outcome = await mergeWithSmartXmlResolution(
      worktreeDir,
      `origin/${st.feature_branch}`,
      `Merge ${st.story_key} (${st.feature_branch}) into ${promo.promotion_key}`,
      ctx.log,
    );

    if (outcome.status === 'CONFLICT') {
      ctx.log(
        `Merge conflict detected while merging ${st.story_key} in ${outcome.conflicts.length} file(s). Pausing for Online Conflict Resolution.`,
      );
      db.prepare(`UPDATE promotion_stories SET merge_status = 'CONFLICT' WHERE id = ?`).run(st.ps_id);
      const now = new Date().toISOString();
      for (const c of outcome.conflicts) {
        db.prepare(
          `INSERT INTO promotion_conflicts (id, promotion_id, user_story_id, file_path, base_content, ours_content, theirs_content, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'UNRESOLVED', ?)`,
        ).run(newId('conf'), promo.id, st.id, c.filePath, c.baseContent, c.oursContent, c.theirsContent, now);
      }
      db.prepare(`UPDATE promotions SET status = 'CONFLICT', updated_at = ? WHERE id = ?`).run(now, promo.id);
      return { waitingConflict: true, status: 'CONFLICT', conflictsCount: outcome.conflicts.length };
    }

    db.prepare(`UPDATE promotion_stories SET merge_status = 'MERGED' WHERE id = ?`).run(st.ps_id);
    ctx.log(`Merged ${st.story_key} cleanly (${outcome.commitSha?.slice(0, 7)}).`);
  }

  // All feature branches merged! Push promotion branch & compute delta package
  const headSha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).stdout.trim();
  ctx.log(`Pushing ${promo.promotion_branch} (${headSha.slice(0, 7)}) to origin...`);
  await runGit(worktreeDir, ['push', '-u', 'origin', `HEAD:refs/heads/${promo.promotion_branch}`, '--force']);

  ctx.log(`Generating delta package (origin/${targetEnv.git_branch}..HEAD)...`);
  const deltaOutDir = path.join(getDataDir(), 'deltas', promo.id);
  const delta = await generateDeltaPackage(
    worktreeDir,
    `origin/${targetEnv.git_branch}`,
    'HEAD',
    deltaOutDir,
  );

  // Tag delta components that originated from a Selective Commit in included User Stories
  const selectiveRows = db
    .prepare(
      `SELECT usm.metadata_type, usm.api_name, usm.file_path
       FROM user_story_metadata usm
       JOIN promotion_stories ps ON ps.user_story_id = usm.user_story_id
       WHERE ps.promotion_id = ? AND usm.action = 'SELECTIVE_COMMIT'`,
    )
    .all(promo.id) as { metadata_type: string; api_name: string; file_path: string }[];

  if (selectiveRows.length > 0) {
    const selKeys = new Set(selectiveRows.map((r) => `${r.metadata_type}:${r.api_name}`));
    const selPaths = new Set(selectiveRows.map((r) => r.file_path));
    for (const c of delta.components) {
      if (
        c.action !== 'DELETE' &&
        (selKeys.has(`${c.metadataType}:${c.member}`) || selPaths.has(c.filePath))
      ) {
        c.action = 'SELECTIVE_COMMIT';
      }
    }
  }

  ctx.log(
    `Delta ready: ${delta.totalAddedOrModified} added/modified, ${delta.totalDeleted} deleted component(s).`,
  );

  // Clean up merge worktree
  await runGit(pipeline.local_repo_path, ['worktree', 'remove', '--force', worktreeDir], true);
  safeRmDir(worktreeDir);

  db.prepare(
    `UPDATE promotions SET head_commit_sha = ?, status = 'MERGED', delta_summary_json = ?, updated_at = ? WHERE id = ?`,
  ).run(
    headSha,
    JSON.stringify({
      packageXml: delta.packageXml,
      destructiveXml: delta.destructiveXml,
      components: delta.components,
      totalAddedOrModified: delta.totalAddedOrModified,
      totalDeleted: delta.totalDeleted,
      zipPath: delta.zipPath,
    }),
    new Date().toISOString(),
    promo.id,
  );

  return { waitingConflict: false, status: 'MERGED', conflictsCount: 0 };
}

export async function executeResolveConflictsAndContinue(
  promotionId: string,
  resolutions: { conflictId: string; resolvedContent: string }[],
  ctx: JobContext,
): Promise<{ waitingConflict: boolean; status: string; conflictsCount: number }> {
  const db = getDb();
  const promo = db.prepare(`SELECT * FROM promotions WHERE id = ?`).get(promotionId) as PromotionRow | undefined;
  if (!promo) throw new Error(`Promotion ${promotionId} not found`);

  const worktreeDir = getPromotionWorktreeDir(promo.id);
  if (!fs.existsSync(worktreeDir)) {
    throw new Error('Promotion conflict worktree is missing; please re-run Merge Promotion Branch.');
  }

  const now = new Date().toISOString();
  for (const res of resolutions) {
    const conf = db
      .prepare(`SELECT * FROM promotion_conflicts WHERE id = ? AND promotion_id = ?`)
      .get(res.conflictId, promo.id) as { id: string; file_path: string; user_story_id: string } | undefined;
    if (!conf) throw new Error(`Conflict ${res.conflictId} not found`);

    const abs = path.join(worktreeDir, conf.file_path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, res.resolvedContent, 'utf8');
    await runGit(worktreeDir, ['add', conf.file_path]);

    db.prepare(
      `UPDATE promotion_conflicts SET resolved_content = ?, status = 'RESOLVED', resolved_at = ? WHERE id = ?`,
    ).run(res.resolvedContent, now, conf.id);
    ctx.log(`Marked conflict resolved: ${conf.file_path}`);
  }

  const remaining = db
    .prepare(`SELECT COUNT(*) as cnt FROM promotion_conflicts WHERE promotion_id = ? AND status = 'UNRESOLVED'`)
    .get(promo.id) as { cnt: number };

  if (remaining.cnt > 0) {
    ctx.log(`${remaining.cnt} unresolved conflict(s) still remaining.`);
    return { waitingConflict: true, status: 'CONFLICT', conflictsCount: remaining.cnt };
  }

  // Commit the resolved merge and mark the conflicted story as MERGED
  const conflictedStory = db
    .prepare(`SELECT id FROM promotion_stories WHERE promotion_id = ? AND merge_status = 'CONFLICT' LIMIT 1`)
    .get(promo.id) as { id: string } | undefined;

  await runGit(worktreeDir, ['commit', '--no-edit'], true);
  // In case commit --no-edit needs a message when MERGE_MSG is absent:
  const mergeHead = path.join(worktreeDir, '.git');
  if (fs.existsSync(mergeHead)) {
    const st = await runGit(worktreeDir, ['status', '--porcelain']);
    if (st.stdout.trim()) {
      await runGit(worktreeDir, ['commit', '-m', `Resolve conflicts in ${promo.promotion_key}`], true);
    }
  }

  if (conflictedStory) {
    db.prepare(`UPDATE promotion_stories SET merge_status = 'MERGED' WHERE id = ?`).run(conflictedStory.id);
  }

  db.prepare(`UPDATE promotions SET status = 'MERGING', updated_at = ? WHERE id = ?`).run(now, promo.id);
  return continueMergingPromotionStories(promo.id, ctx);
}

export async function executeDeployPromotion(
  promotionId: string,
  checkOnly: boolean,
  ctx: JobContext,
): Promise<{ success: boolean; deployId: string; summary: unknown }> {
  const db = getDb();
  const promo = db.prepare(`SELECT * FROM promotions WHERE id = ?`).get(promotionId) as PromotionRow | undefined;
  if (!promo) throw new Error(`Promotion ${promotionId} not found`);

  const pipeline = getPipeline(promo.pipeline_id);
  const targetEnv = getEnv(promo.target_env_id);
  const targetOrg = getOrg(targetEnv.org_id);

  await fetchRepoOrigin(pipeline);

  // Re-generate fresh delta zip to guarantee exact match with current target env branch
  const deltaOutDir = path.join(getDataDir(), 'deltas', promo.id);
  const wtDir = path.join(getDataDir(), 'worktrees', `deploy-${promo.id}-${Date.now()}`);
  const delta = await withWorktree(
    pipeline.local_repo_path,
    wtDir,
    `origin/${promo.promotion_branch}`,
    null,
    async (wt) => {
      return generateDeltaPackage(wt, `origin/${targetEnv.git_branch}`, 'HEAD', deltaOutDir);
    },
  );

  if (delta.totalAddedOrModified === 0 && delta.totalDeleted === 0) {
    throw new Error(
      `Delta package between ${targetEnv.git_branch} and ${promo.promotion_branch} has 0 components. Click "Rebuild / Merge Promotion Branch" first.`,
    );
  }

  db.prepare(`UPDATE promotions SET status = ?, check_only = ?, updated_at = ? WHERE id = ?`).run(
    checkOnly ? 'VALIDATING' : 'DEPLOYING',
    checkOnly ? 1 : 0,
    new Date().toISOString(),
    promo.id,
  );

  const deployResult = await deployDeltaZipToOrg(
    targetOrg,
    delta.zipPath,
    {
      checkOnly,
      testLevel: promo.test_level || 'NoTestRun',
    },
    ctx.log,
  );

  if (!deployResult.success) {
    db.prepare(`UPDATE promotions SET status = 'FAILED', sf_deploy_id = ?, updated_at = ? WHERE id = ?`).run(
      deployResult.id,
      new Date().toISOString(),
      promo.id,
    );
    const errMsg = deployResult.componentFailures.map((f) => `${f.fullName}: ${f.problem}`).join('; ')
      || deployResult.testFailures.map((t) => `${t.name}.${t.methodName}: ${t.message}`).join('; ')
      || 'Salesforce deployment failed';
    throw new Error(errMsg);
  }

  if (checkOnly) {
    db.prepare(`UPDATE promotions SET status = 'VALIDATED', sf_deploy_id = ?, updated_at = ? WHERE id = ?`).run(
      deployResult.id,
      new Date().toISOString(),
      promo.id,
    );
    return { success: true, deployId: deployResult.id, summary: deployResult };
  }

  // Live deployment succeeded! Finalize Git: merge promotion branch into target environment branch!
  ctx.log(`Deployment succeeded! Merging ${promo.promotion_branch} into ${targetEnv.git_branch}...`);
  const finalizeWt = path.join(getDataDir(), 'worktrees', `finalize-${promo.id}-${Date.now()}`);
  await withWorktree(
    pipeline.local_repo_path,
    finalizeWt,
    `origin/${targetEnv.git_branch}`,
    null,
    async (wt) => {
      await runGit(wt, [
        'merge',
        '--no-ff',
        `origin/${promo.promotion_branch}`,
        '-m',
        `Deploy ${promo.promotion_key} to ${targetEnv.name} (${deployResult.id})`,
      ]);
      await runGit(wt, ['push', 'origin', `HEAD:refs/heads/${targetEnv.git_branch}`]);
    },
  );
  await runGit(pipeline.local_repo_path, ['fetch', 'origin'], true);

  const now = new Date().toISOString();
  db.prepare(`UPDATE promotions SET status = 'COMPLETED', sf_deploy_id = ?, updated_at = ? WHERE id = ?`).run(
    deployResult.id,
    now,
    promo.id,
  );

  // Move User Stories to target environment ONLY for forward promotions
  if (!promo.is_back_promotion) {
    const storyIds = db
      .prepare(`SELECT user_story_id FROM promotion_stories WHERE promotion_id = ?`)
      .all(promo.id) as { user_story_id: string }[];
    for (const s of storyIds) {
      db.prepare(`UPDATE user_stories SET environment_id = ?, status = 'PROMOTED', updated_at = ? WHERE id = ?`).run(
        targetEnv.id,
        now,
        s.user_story_id,
      );
    }
  }

  return { success: true, deployId: deployResult.id, summary: deployResult };
}

export interface PreviewDiffFile {
  filePath: string;
  baseContent: string;
  orgContent: string;
}

const previewCache = new Map<string, { files: PreviewDiffFile[]; expiresAt: number }>();

export async function previewStoryComponentDiff(
  storyId: string,
  component: { type: string; fullName: string },
  forceRefresh = false,
): Promise<{ files: PreviewDiffFile[] }> {
  const db = getDb();
  const story = db.prepare(`SELECT * FROM user_stories WHERE id = ?`).get(storyId) as StoryRow | undefined;
  if (!story) throw new Error(`User story ${storyId} not found`);

  const pipeline = getPipeline(story.pipeline_id);
  const env = getEnv(story.environment_id);
  const org = getOrg(env.org_id);

  const cacheKey = `${story.pipeline_id}:${org.id}:${component.type}:${component.fullName}`;
  const cached = previewCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { files: cached.files };
  }

  // Only fetch if local mirror lacks the main branch ref
  const hasMainRef = await runGit(pipeline.local_repo_path, ['rev-parse', '--verify', `origin/${pipeline.main_branch}`], true);
  if (hasMainRef.exitCode !== 0) {
    await fetchRepoOrigin(pipeline);
  }

  const previewDir = path.join(getDataDir(), 'worktrees', `preview-${story.id}-${Date.now()}`);
  fs.mkdirSync(previewDir, { recursive: true });

  try {
    let retrievedFiles: string[] = [];
    if (org.auth_method === 'DEMO') {
      // Demo mode fallback: show diff between main and feature/env branch or sample file
      const tree = await runGit(pipeline.local_repo_path, ['ls-tree', '-r', '--name-only', `origin/${pipeline.main_branch}`], true);
      const candidates = tree.stdout.split(/\r?\n/).filter((f) => f.includes(component.fullName.split('.')[0]));
      for (const rel of candidates.slice(0, 2)) {
        const show = await runGit(pipeline.local_repo_path, ['show', `origin/${pipeline.main_branch}:${rel}`], true);
        if (show.exitCode === 0) {
          const abs = path.join(previewDir, rel);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, show.stdout, 'utf8');
          retrievedFiles.push(rel);
        }
      }
    } else {
      retrievedFiles = await retrieveMetadataToSfdxDir(org, [component], previewDir);
    }

    const files: PreviewDiffFile[] = [];
    for (const relPath of retrievedFiles) {
      const orgContent = fs.readFileSync(path.join(previewDir, relPath), 'utf8');
      const baseRes = await runGit(
        pipeline.local_repo_path,
        ['show', `origin/${pipeline.main_branch}:${relPath}`],
        true,
      );
      let baseContent = baseRes.exitCode === 0 ? baseRes.stdout : '';

      // Fallback: if origin/main still stores legacy monolithic objects/<Obj>.object, extract only the matching sub-component
      if (!baseContent && relPath.endsWith('.field-meta.xml') && relPath.includes('/objects/')) {
        const match = relPath.match(/\/objects\/([^/]+)\/fields\/([^/]+)\.field-meta\.xml$/);
        if (match) {
          const [, objName, fieldName] = match;
          const legacyRes = await runGit(
            pipeline.local_repo_path,
            ['show', `origin/${pipeline.main_branch}:force-app/main/default/objects/${objName}.object`],
            true,
          );
          if (legacyRes.exitCode === 0 && legacyRes.stdout.trim()) {
            try {
              const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false });
              const parsed = parser.parse(legacyRes.stdout) as { CustomObject?: { fields?: Record<string, unknown> | Record<string, unknown>[] } };
              const rawFields = parsed.CustomObject?.fields;
              const arr = rawFields ? (Array.isArray(rawFields) ? rawFields : [rawFields]) : [];
              const found = arr.find((f) => String(f?.fullName) === fieldName);
              if (found) {
                const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', format: true, indentBy: '    ', suppressEmptyNode: false });
                baseContent = `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build({ CustomField: { '@_xmlns': 'http://soap.sforce.com/2006/04/metadata', ...found } })}`;
              }
            } catch {
              // ignore
            }
          }
        }
      }

      files.push({ filePath: relPath, baseContent, orgContent });
    }

    previewCache.set(cacheKey, { files, expiresAt: Date.now() + 90_000 });
    return { files };
  } finally {
    safeRmDir(previewDir);
  }
}
