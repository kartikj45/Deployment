import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router, Request } from 'express';
import { XMLParser } from 'fast-xml-parser';
import { getDataDir, getDb, newId } from '../db/schema.js';
import { encryptSecret, decryptSecret } from '../db/crypto.js';
import {
  createBareSampleRemote,
  ensureLocalMirrorRepo,
  getGitDiffSummary,
  runGit,
} from '../git/gitEngine.js';
import {
  listLocalRepoMetadata,
  listOrgMetadata,
  OrgRecord,
  retrieveSingleMetadataFiles,
  verifyOrgConnection,
} from '../salesforce/sfClient.js';
import { enqueueJob } from '../jobs/jobRunner.js';
import {
  executeBuildPromotionBranch,
  executeCommitUserStory,
  executeDeployPromotion,
  executeResolveConflictsAndContinue,
  previewStoryComponentDiff,
} from '../services/promotionService.js';
import { bootstrapSamplePipeline } from '../services/demoBootstrap.js';

export const apiRouter = Router();

async function isBranchMergedInto(
  repoPath: string,
  featureBranch: string,
  targetBranch: string,
): Promise<boolean> {
  const res = await runGit(
    repoPath,
    ['merge-base', '--is-ancestor', `origin/${featureBranch}`, `origin/${targetBranch}`],
    true,
  );
  return res.exitCode === 0;
}

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'odapoc-git-server' });
});

// ---------------- DEMO BOOTSTRAP ----------------
apiRouter.post('/demo/bootstrap', async (_req, res, next) => {
  try {
    const result = await bootstrapSamplePipeline();
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/demo/reset', async (_req, res, next) => {
  try {
    const db = getDb();
    db.exec(`
      DELETE FROM jobs;
      DELETE FROM promotion_conflicts;
      DELETE FROM promotion_stories;
      DELETE FROM promotions;
      DELETE FROM user_story_metadata;
      DELETE FROM user_stories;
      DELETE FROM pipeline_connections;
      DELETE FROM environments;
      DELETE FROM pipelines;
      DELETE FROM orgs;
    `);
    const dataDir = getDataDir();
    for (const folder of ['remotes', 'repos', 'worktrees', 'deltas']) {
      fs.rmSync(path.join(dataDir, folder), { recursive: true, force: true });
    }
    const result = await bootstrapSamplePipeline();
    res.json({ reset: true, ...result });
  } catch (err) {
    next(err);
  }
});

// ---------------- ORGS ----------------
apiRouter.get('/orgs', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, org_id, instance_url, login_url, username, org_type, auth_method, connection_status, last_checked_at, created_at
       FROM orgs ORDER BY created_at ASC`,
    )
    .all();
  res.json(rows);
});

apiRouter.post('/orgs', async (req, res, next) => {
  try {
    const {
      name,
      orgType = 'SANDBOX',
      authMethod = 'SFDX_AUTH_URL',
      loginUrl,
      sfdxAuthUrl,
      username,
      password,
      securityToken,
      refreshToken,
      clientId,
      clientSecret,
      instanceUrl,
    } = req.body;

    if (!name) {
      res.status(400).json({ error: 'Org name is required' });
      return;
    }

    const db = getDb();
    const id = newId('org');
    const now = new Date().toISOString();
    const resolvedLoginUrl =
      loginUrl ||
      (orgType === 'PROD' || orgType === 'DEV'
        ? 'https://login.salesforce.com'
        : 'https://test.salesforce.com');

    const secretPayload = {
      sfdxAuthUrl,
      username,
      password,
      securityToken,
      refreshToken,
      clientId,
      clientSecret,
      instanceUrl,
    };

    const encrypted = encryptSecret(JSON.stringify(secretPayload));
    db.prepare(
      `INSERT INTO orgs (id, name, instance_url, login_url, username, org_type, auth_method, encrypted_secret, connection_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
    ).run(id, name, instanceUrl || null, resolvedLoginUrl, username || null, orgType, authMethod, encrypted, now);

    const org = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(id) as unknown as OrgRecord;
    const verification = await verifyOrgConnection(org);

    db.prepare(
      `UPDATE orgs SET org_id = ?, instance_url = COALESCE(?, instance_url), username = COALESCE(?, username), connection_status = ?, last_checked_at = ? WHERE id = ?`,
    ).run(
      verification.orgId || null,
      verification.instanceUrl || null,
      verification.username || null,
      verification.ok ? 'CONNECTED' : 'ERROR',
      now,
      id,
    );

    const saved = db
      .prepare(
        `SELECT id, name, org_id, instance_url, login_url, username, org_type, auth_method, connection_status, last_checked_at, created_at FROM orgs WHERE id = ?`,
      )
      .get(id);

    res.status(201).json({ org: saved, verification });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orgs/:id/verify', async (req, res, next) => {
  try {
    const db = getDb();
    const org = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(req.params.id) as OrgRecord | undefined;
    if (!org) {
      res.status(404).json({ error: 'Org not found' });
      return;
    }
    const result = await verifyOrgConnection(org);
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE orgs SET org_id = COALESCE(?, org_id), instance_url = COALESCE(?, instance_url), username = COALESCE(?, username), connection_status = ?, last_checked_at = ? WHERE id = ?`,
    ).run(
      result.orgId || null,
      result.instanceUrl || null,
      result.username || null,
      result.ok ? 'CONNECTED' : 'ERROR',
      now,
      org.id,
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/orgs/:id', (req, res) => {
  const db = getDb();
  db.prepare(`DELETE FROM orgs WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true });
});

apiRouter.get('/orgs/:id/metadata', async (req, res, next) => {
  try {
    const db = getDb();
    const org = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(req.params.id) as OrgRecord | undefined;
    if (!org) {
      res.status(404).json({ error: 'Org not found' });
      return;
    }
    const pipelineId = req.query.pipelineId as string | undefined;
    let repoDir: string | undefined;
    if (pipelineId) {
      const p = db.prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`).get(pipelineId) as
        | { local_repo_path: string }
        | undefined;
      repoDir = p?.local_repo_path;
    } else {
      const p = db.prepare(`SELECT local_repo_path FROM pipelines LIMIT 1`).get() as
        | { local_repo_path: string }
        | undefined;
      repoDir = p?.local_repo_path;
    }

    const forceRefresh = req.query.refresh === 'true';
    const items = await listOrgMetadata(org, repoDir, forceRefresh);
    res.json(items);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/orgs/:id/metadata-file', async (req, res, next) => {
  try {
    const db = getDb();
    const org = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(req.params.id) as OrgRecord | undefined;
    if (!org) {
      res.status(404).json({ error: 'Org not found' });
      return;
    }
    const type = String(req.query.type || '').trim();
    const fullName = String(req.query.fullName || '').trim();
    if (!type || !fullName) {
      res.status(400).json({ error: 'type and fullName query parameters are required' });
      return;
    }
    const pipelineId = req.query.pipelineId as string | undefined;
    let repoDir: string | undefined;
    if (pipelineId) {
      const p = db.prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`).get(pipelineId) as
        | { local_repo_path: string }
        | undefined;
      repoDir = p?.local_repo_path;
    }
    const forceRefresh = req.query.refresh === 'true';
    const files = await retrieveSingleMetadataFiles(org, { type, fullName }, repoDir, forceRefresh);
    res.json({ type, fullName, files });
  } catch (err) {
    next(err);
  }
});

// ---------------- SALESFORCE WEB OAUTH 2.0 ----------------
interface PendingOAuthState {
  name: string;
  orgType: 'SANDBOX' | 'DEV' | 'PROD';
  loginUrl: string;
  callbackUrl: string;
  clientId: string;
  clientSecret: string;
  codeVerifier: string;
  expiresAt: number;
}
const pendingOAuthStates = new Map<string, PendingOAuthState>();

function getPublicBaseUrl(req: Request): string {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || 'localhost:4000';
  return `${proto}://${host}`;
}

function getSalesforceOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
  source: 'env' | 'db' | 'none';
} {
  if (process.env.SF_OAUTH_CLIENT_ID) {
    return {
      clientId: process.env.SF_OAUTH_CLIENT_ID.trim(),
      clientSecret: (process.env.SF_OAUTH_CLIENT_SECRET || '').trim(),
      source: 'env',
    };
  }
  const db = getDb();
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'sf_oauth_app'`).get() as
    | { value: string }
    | undefined;
  if (row) {
    const raw = decryptSecret(row.value);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { clientId?: string; clientSecret?: string };
        if (parsed.clientId) {
          return {
            clientId: parsed.clientId.trim(),
            clientSecret: (parsed.clientSecret || '').trim(),
            source: 'db',
          };
        }
      } catch {
        // ignore invalid json
      }
    }
  }
  return { clientId: '', clientSecret: '', source: 'none' };
}

function maskClientId(id: string): string {
  if (!id) return '';
  if (id.length <= 10) return `${id.slice(0, 3)}...`;
  return `${id.slice(0, 6)}...${id.slice(-4)}`;
}

apiRouter.get('/oauth/salesforce/config', (req, res) => {
  const creds = getSalesforceOAuthCredentials();
  const callbackUrl = `${getPublicBaseUrl(req)}/api/oauth/salesforce/callback`;
  res.json({
    configured: Boolean(creds.clientId),
    source: creds.source,
    clientIdMasked: maskClientId(creds.clientId),
    callbackUrl,
  });
});

apiRouter.post('/oauth/salesforce/config', (req, res) => {
  const { clientId, clientSecret } = req.body as { clientId?: string; clientSecret?: string };
  if (!clientId || !clientId.trim()) {
    res.status(400).json({ error: 'Connected App / External Client App Consumer Key (clientId) is required' });
    return;
  }
  const db = getDb();
  const encrypted = encryptSecret(
    JSON.stringify({ clientId: clientId.trim(), clientSecret: (clientSecret || '').trim() }),
  );
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('sf_oauth_app', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(encrypted, new Date().toISOString());

  const callbackUrl = `${getPublicBaseUrl(req)}/api/oauth/salesforce/callback`;
  res.json({
    configured: true,
    source: 'db',
    clientIdMasked: maskClientId(clientId.trim()),
    callbackUrl,
  });
});

apiRouter.post('/oauth/salesforce/start', (req, res) => {
  const { name, orgType = 'DEV', customLoginUrl } = req.body as {
    name?: string;
    orgType?: 'SANDBOX' | 'DEV' | 'PROD';
    customLoginUrl?: string;
  };
  const creds = getSalesforceOAuthCredentials();
  if (!creds.clientId) {
    res.status(400).json({
      error:
        'Salesforce OAuth App is not configured yet. Enter your Connected App / External Client App Consumer Key & Secret first.',
    });
    return;
  }

  const loginUrl =
    (customLoginUrl && customLoginUrl.trim()) ||
    (orgType === 'SANDBOX' ? 'https://test.salesforce.com' : 'https://login.salesforce.com');
  const callbackUrl = `${getPublicBaseUrl(req)}/api/oauth/salesforce/callback`;
  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  // Prune expired entries
  const now = Date.now();
  for (const [k, v] of pendingOAuthStates.entries()) {
    if (v.expiresAt < now) pendingOAuthStates.delete(k);
  }

  pendingOAuthStates.set(state, {
    name: (name || `${orgType} Org`).trim(),
    orgType,
    loginUrl: loginUrl.replace(/\/+$/, ''),
    callbackUrl,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    codeVerifier,
    expiresAt: now + 10 * 60_000,
  });

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: creds.clientId,
    redirect_uri: callbackUrl,
    scope: 'api refresh_token offline_access',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'login consent',
  });

  res.json({
    authorizeUrl: `${loginUrl.replace(/\/+$/, '')}/services/oauth2/authorize?${params.toString()}`,
    callbackUrl,
  });
});

function renderOAuthPopupHtml(payload: { ok: boolean; message: string; orgName?: string; username?: string }) {
  const safeJson = JSON.stringify({ type: 'odapoc-sf-oauth-complete', ...payload });
  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Odapoc Salesforce OAuth</title></head>
<body style="font-family:system-ui,sans-serif;background:#f3f3f3;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <div style="background:#fff;border:1px solid #dddbda;border-radius:8px;padding:24px;max-width:440px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <h2 style="margin:0 0 8px;color:${payload.ok ? '#2E844A' : '#BA0517'};font-size:18px;">
      ${payload.ok ? 'Salesforce Org Connected' : 'Salesforce OAuth Failed'}
    </h2>
    <p style="color:#444;font-size:14px;margin:0 0 16px;">${escapeHtml(payload.message)}</p>
    <p style="color:#706e6b;font-size:12px;margin:0;">This window will close automatically...</p>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage(${safeJson}, '*');
        setTimeout(() => window.close(), 1200);
      } else {
        setTimeout(() => { window.location.href = '/settings'; }, 1500);
      }
    } catch (e) {}
  </script>
</body>
</html>`;
}

apiRouter.get('/oauth/salesforce/callback', async (req, res) => {
  const error = req.query.error as string | undefined;
  const errorDesc = req.query.error_description as string | undefined;
  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;

  if (error) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthPopupHtml({ ok: false, message: errorDesc || error }));
    return;
  }

  if (!code || !state) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthPopupHtml({ ok: false, message: 'Missing authorization code or state from Salesforce.' }));
    return;
  }

  const pending = pendingOAuthStates.get(state);
  pendingOAuthStates.delete(state);
  if (!pending || pending.expiresAt < Date.now()) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthPopupHtml({ ok: false, message: 'OAuth session expired. Please try connecting again.' }));
    return;
  }

  try {
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: pending.clientId,
      redirect_uri: pending.callbackUrl,
      code_verifier: pending.codeVerifier,
    });
    if (pending.clientSecret) {
      tokenBody.set('client_secret', pending.clientSecret);
    }

    const tokenRes = await fetch(`${pending.loginUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      instance_url?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenJson.access_token || !tokenJson.instance_url) {
      throw new Error(tokenJson.error_description || tokenJson.error || 'Token exchange failed');
    }

    if (!tokenJson.refresh_token) {
      throw new Error(
        'Salesforce did not return a refresh_token. Make sure your Connected App / External Client App has the "refresh_token" (offline_access) scope enabled.',
      );
    }

    const id = newId('org');
    const now = new Date().toISOString();
    const secretPayload = {
      clientId: pending.clientId,
      clientSecret: pending.clientSecret,
      refreshToken: tokenJson.refresh_token,
      accessToken: tokenJson.access_token,
      instanceUrl: tokenJson.instance_url,
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO orgs (id, name, instance_url, login_url, org_type, auth_method, encrypted_secret, connection_status, created_at)
       VALUES (?, ?, ?, ?, ?, 'OAUTH2', ?, 'PENDING', ?)`,
    ).run(
      id,
      pending.name,
      tokenJson.instance_url,
      pending.loginUrl,
      pending.orgType,
      encryptSecret(JSON.stringify(secretPayload)),
      now,
    );

    const orgRecord = db.prepare(`SELECT * FROM orgs WHERE id = ?`).get(id) as unknown as OrgRecord;
    const verification = await verifyOrgConnection(orgRecord);
    db.prepare(
      `UPDATE orgs SET org_id = ?, instance_url = COALESCE(?, instance_url), username = COALESCE(?, username), connection_status = ?, last_checked_at = ? WHERE id = ?`,
    ).run(
      verification.orgId || null,
      verification.instanceUrl || null,
      verification.username || null,
      verification.ok ? 'CONNECTED' : 'ERROR',
      now,
      id,
    );

    res.type('html').send(
      renderOAuthPopupHtml({
        ok: verification.ok,
        orgName: pending.name,
        username: verification.username,
        message: verification.ok
          ? `Connected "${pending.name}" (${verification.username || tokenJson.instance_url}).`
          : `Saved org, but verification failed: ${verification.error}`,
      }),
    );
  } catch (err) {
    res
      .status(500)
      .type('html')
      .send(renderOAuthPopupHtml({ ok: false, message: err instanceof Error ? err.message : String(err) }));
  }
});

// ---------------- PIPELINES ----------------
apiRouter.get('/pipelines', async (_req, res, next) => {
  try {
    const db = getDb();
    const pipelines = db
      .prepare(
        `SELECT * FROM pipelines ORDER BY CASE WHEN git_provider = 'LOCAL' THEN 1 ELSE 0 END ASC, created_at DESC`,
      )
      .all() as {
      id: string;
      name: string;
      git_provider: string;
      git_repo_url: string;
      local_repo_path: string;
      main_branch: string;
      source_dir: string;
      created_at: string;
    }[];

    const full = await Promise.all(
      pipelines.map(async (p) => {
        const environments = db
          .prepare(
            `SELECT e.*, o.name as org_name, o.auth_method as org_auth_method, o.connection_status as org_status
             FROM environments e
             LEFT JOIN orgs o ON o.id = e.org_id
             WHERE e.pipeline_id = ?
             ORDER BY e.pos_x ASC, e.pos_y ASC`,
          )
          .all(p.id) as { id: string; git_branch: string; [k: string]: unknown }[];

        const connections = db
          .prepare(`SELECT * FROM pipeline_connections WHERE pipeline_id = ?`)
          .all(p.id) as {
          id: string;
          source_env_id: string;
          target_env_id: string;
          require_validation: number;
          test_level: string;
          auto_back_promote: number;
        }[];

        const stories = db
          .prepare(`SELECT * FROM user_stories WHERE pipeline_id = ?`)
          .all(p.id) as {
          id: string;
          story_key: string;
          environment_id: string;
          feature_branch: string;
          status: string;
        }[];

        const envMap = new Map(environments.map((e) => [e.id, e]));

        const enrichedConnections = await Promise.all(
          connections.map(async (c) => {
            const srcEnv = envMap.get(c.source_env_id);
            const dstEnv = envMap.get(c.target_env_id);
            let aheadCount = 0;
            let behindCount = 0;
            if (srcEnv && dstEnv && fs.existsSync(p.local_repo_path)) {
              for (const st of stories) {
                if (st.status === 'DRAFT') continue;
                const inTarget = await isBranchMergedInto(
                  p.local_repo_path,
                  st.feature_branch,
                  dstEnv.git_branch,
                );
                if (st.environment_id === srcEnv.id && !inTarget) {
                  aheadCount++;
                }
                const inSource = await isBranchMergedInto(
                  p.local_repo_path,
                  st.feature_branch,
                  srcEnv.git_branch,
                );
                if (inTarget && !inSource) {
                  behindCount++;
                }
              }
            }
            return { ...c, aheadCount, behindCount };
          }),
        );

        return {
          ...p,
          encrypted_git_token: undefined,
          environments,
          connections: enrichedConnections,
        };
      }),
    );

    res.json(full);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/pipelines', async (req, res, next) => {
  try {
    const {
      name,
      gitProvider = 'GITHUB',
      gitRepoUrl,
      gitToken,
      mainBranch = 'main',
      environments = [],
      connections = [],
    } = req.body;

    if (!name) {
      res.status(400).json({ error: 'Pipeline name is required' });
      return;
    }

    const db = getDb();
    const pipelineId = newId('pipe');
    const now = new Date().toISOString();
    const dataDir = getDataDir();
    const localRepoPath = path.join(dataDir, 'repos', pipelineId);

    let resolvedUrl = gitRepoUrl;
    const envBranches = environments.map((e: { gitBranch: string }) => e.gitBranch).filter(Boolean);

    if (!resolvedUrl || gitProvider === 'LOCAL') {
      const barePath = path.join(dataDir, 'remotes', `${pipelineId}.git`);
      const seedPath = path.join(dataDir, 'tmp-seed-' + pipelineId);
      await createBareSampleRemote(barePath, seedPath, mainBranch, envBranches);
      fs.rmSync(seedPath, { recursive: true, force: true });
      resolvedUrl = barePath;
    }

    await ensureLocalMirrorRepo(resolvedUrl, localRepoPath, mainBranch, envBranches, gitToken);

    db.prepare(
      `INSERT INTO pipelines (id, name, git_provider, git_repo_url, local_repo_path, encrypted_git_token, main_branch, source_dir, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'force-app/main/default', ?)`,
    ).run(
      pipelineId,
      name,
      gitProvider,
      resolvedUrl,
      localRepoPath,
      gitToken ? encryptSecret(gitToken) : null,
      mainBranch,
      now,
    );

    const createdEnvs: Record<string, string> = {};
    for (let i = 0; i < environments.length; i++) {
      const e = environments[i];
      const envId = newId('env');
      createdEnvs[e.name] = envId;
      db.prepare(
        `INSERT INTO environments (id, pipeline_id, name, org_id, git_branch, env_type, pos_x, pos_y, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        envId,
        pipelineId,
        e.name,
        e.orgId || null,
        e.gitBranch,
        e.envType || 'DEV',
        e.posX ?? i * 280 + 40,
        e.posY ?? 120,
        now,
      );
    }

    for (const c of connections) {
      const srcId = createdEnvs[c.sourceEnvName] || c.sourceEnvId;
      const dstId = createdEnvs[c.targetEnvName] || c.targetEnvId;
      if (srcId && dstId) {
        db.prepare(
          `INSERT INTO pipeline_connections (id, pipeline_id, source_env_id, target_env_id, require_validation, test_level, auto_back_promote, created_at)
           VALUES (?, ?, ?, ?, 1, ?, 0, ?)`,
        ).run(newId('conn'), pipelineId, srcId, dstId, c.testLevel || 'NoTestRun', now);
      }
    }

    res.status(201).json({ id: pipelineId });
  } catch (err) {
    next(err);
  }
});

apiRouter.patch('/environments/:id', (req, res) => {
  const { orgId } = req.body as { orgId: string | null };
  const db = getDb();
  const existing = db.prepare(`SELECT id FROM environments WHERE id = ?`).get(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Environment not found' });
    return;
  }
  db.prepare(`UPDATE environments SET org_id = ? WHERE id = ?`).run(orgId || null, req.params.id);
  res.json({ updated: true });
});

apiRouter.post('/pipelines/:id/sync', async (req, res, next) => {
  try {
    const db = getDb();
    const pipeline = db.prepare(`SELECT * FROM pipelines WHERE id = ?`).get(req.params.id) as
      | { id: string; git_repo_url: string; local_repo_path: string; encrypted_git_token: string | null; main_branch: string }
      | undefined;
    if (!pipeline) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }
    const envs = db
      .prepare(`SELECT git_branch FROM environments WHERE pipeline_id = ?`)
      .all(pipeline.id) as { git_branch: string }[];
    const token = decryptSecret(pipeline.encrypted_git_token);

    const { jobId } = enqueueJob({ jobType: 'SYNC_REPO', pipelineId: pipeline.id }, async (ctx) => {
      await ensureLocalMirrorRepo(
        pipeline.git_repo_url,
        pipeline.local_repo_path,
        pipeline.main_branch,
        envs.map((e) => e.git_branch),
        token,
        ctx.log,
      );
      return { synced: true };
    });
    res.json({ jobId });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/pipelines/:id/branches', async (req, res, next) => {
  try {
    const db = getDb();
    const pipeline = db
      .prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`)
      .get(req.params.id) as { local_repo_path: string } | undefined;
    if (!pipeline || !fs.existsSync(pipeline.local_repo_path)) {
      res.json([]);
      return;
    }
    const branchRes = await runGit(
      pipeline.local_repo_path,
      ['for-each-ref', '--sort=-committerdate', 'refs/remotes/origin', '--format=%(refname:short)|%(objectname:short)|%(committerdate:relative)|%(subject)'],
      true,
    );
    const branches = branchRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('origin/HEAD'))
      .map((line) => {
        const [ref, sha, date, ...subj] = line.split('|');
        return {
          branch: ref.replace(/^origin\//, ''),
          sha,
          date,
          subject: subj.join('|'),
        };
      });
    res.json(branches);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/pipelines/:id/branch-tree', async (req, res, next) => {
  try {
    const branch = String(req.query.branch || 'main').trim();
    const db = getDb();
    const pipeline = db
      .prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`)
      .get(req.params.id) as { local_repo_path: string } | undefined;
    if (!pipeline || !fs.existsSync(pipeline.local_repo_path)) {
      res.json({ branch, files: [], commits: [] });
      return;
    }

    const ref = `origin/${branch}`;
    const exists = await runGit(pipeline.local_repo_path, ['rev-parse', '--verify', ref], true);
    if (exists.exitCode !== 0) {
      res.json({ branch, files: [], commits: [], notFound: true });
      return;
    }

    const [treeRes, logRes] = await Promise.all([
      runGit(pipeline.local_repo_path, ['ls-tree', '-r', '--name-only', ref], true),
      runGit(
        pipeline.local_repo_path,
        ['log', '-n', '15', '--format=%h|%an|%ar|%s', ref],
        true,
      ),
    ]);

    const files = treeRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .sort();

    const commits = logRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, author, date, ...msg] = line.split('|');
        return { sha, author, date, message: msg.join('|') };
      });

    res.json({ branch, files, commits });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/pipelines/:id/branch-file', async (req, res, next) => {
  try {
    const branch = String(req.query.branch || 'main').trim();
    const filePath = String(req.query.filePath || '').trim();
    if (!filePath) {
      res.status(400).json({ error: 'filePath is required' });
      return;
    }
    const db = getDb();
    const pipeline = db
      .prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`)
      .get(req.params.id) as { local_repo_path: string } | undefined;
    if (!pipeline || !fs.existsSync(pipeline.local_repo_path)) {
      res.status(404).json({ error: 'Pipeline repository not found' });
      return;
    }

    const showRes = await runGit(
      pipeline.local_repo_path,
      ['show', `origin/${branch}:${filePath}`],
      true,
    );
    if (showRes.exitCode !== 0) {
      res.status(404).json({ error: `File not found on branch ${branch}` });
      return;
    }

    res.json({ branch, filePath, content: showRes.stdout });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/pipelines/:id/repo-files', (req, res) => {
  const db = getDb();
  const pipeline = db
    .prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`)
    .get(req.params.id) as { local_repo_path: string } | undefined;
  if (!pipeline) {
    res.json([]);
    return;
  }
  res.json(listLocalRepoMetadata(pipeline.local_repo_path));
});

apiRouter.get('/pipelines/:id/main-components', async (req, res, next) => {
  try {
    const db = getDb();
    const pipeline = db
      .prepare(`SELECT local_repo_path, main_branch FROM pipelines WHERE id = ?`)
      .get(req.params.id) as { local_repo_path: string; main_branch: string } | undefined;
    if (!pipeline || !fs.existsSync(pipeline.local_repo_path)) {
      res.json([]);
      return;
    }

    const ref = `origin/${pipeline.main_branch}`;
    const tree = await runGit(pipeline.local_repo_path, ['ls-tree', '-r', '--name-only', ref], true);
    const files = tree.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const items: { type: string; fullName: string; fileName: string; lastModifiedByName: string }[] = [];
    const parser = new XMLParser({ ignoreAttributes: false });

    for (const f of files) {
      if (f.endsWith('.cls')) {
        items.push({ type: 'ApexClass', fullName: path.basename(f, '.cls'), fileName: f, lastModifiedByName: 'Git main' });
      } else if (f.endsWith('.trigger')) {
        items.push({ type: 'ApexTrigger', fullName: path.basename(f, '.trigger'), fileName: f, lastModifiedByName: 'Git main' });
      } else if (f.endsWith('.flow-meta.xml')) {
        items.push({ type: 'Flow', fullName: path.basename(f, '.flow-meta.xml'), fileName: f, lastModifiedByName: 'Git main' });
      } else if (f.endsWith('.field-meta.xml') && f.includes('/objects/')) {
        const parts = f.split('/');
        const objIdx = parts.indexOf('objects');
        if (objIdx !== -1 && parts[objIdx + 1]) {
          items.push({
            type: 'CustomField',
            fullName: `${parts[objIdx + 1]}.${path.basename(f, '.field-meta.xml')}`,
            fileName: f,
            lastModifiedByName: 'Git main',
          });
        }
      } else if (f.includes('/objects/') && f.endsWith('.object')) {
        const objName = path.basename(f, '.object');
        const show = await runGit(pipeline.local_repo_path, ['show', `${ref}:${f}`], true);
        if (show.exitCode === 0) {
          try {
            const parsed = parser.parse(show.stdout) as { CustomObject?: { fields?: { fullName?: string } | { fullName?: string }[] } };
            const fields = parsed.CustomObject?.fields;
            const arr = fields ? (Array.isArray(fields) ? fields : [fields]) : [];
            for (const fld of arr) {
              if (fld?.fullName) {
                items.push({
                  type: 'CustomField',
                  fullName: `${objName}.${fld.fullName}`,
                  fileName: f,
                  lastModifiedByName: 'Git main',
                });
              }
            }
          } catch {
            // ignore
          }
        }
      }
    }
    res.json(items);
  } catch (err) {
    next(err);
  }
});

// ---------------- USER STORIES ----------------
apiRouter.get('/user-stories', (req, res) => {
  const db = getDb();
  const pipelineId = req.query.pipelineId as string | undefined;
  const rows = pipelineId
    ? db
        .prepare(
          `SELECT us.*, e.name as environment_name, e.git_branch as environment_branch
           FROM user_stories us
           JOIN environments e ON e.id = us.environment_id
           WHERE us.pipeline_id = ?
           ORDER BY us.created_at DESC`,
        )
        .all(pipelineId)
    : db
        .prepare(
          `SELECT us.*, e.name as environment_name, e.git_branch as environment_branch
           FROM user_stories us
           JOIN environments e ON e.id = us.environment_id
           ORDER BY us.created_at DESC`,
        )
        .all();
  res.json(rows);
});

apiRouter.post('/user-stories', (req, res) => {
  const { pipelineId, storyKey, title, description = '', developer = 'Developer', environmentId } = req.body;
  if (!pipelineId || !storyKey || !title || !environmentId) {
    res.status(400).json({ error: 'pipelineId, storyKey, title, and environmentId are required' });
    return;
  }
  const db = getDb();
  const id = newId('us');
  const now = new Date().toISOString();
  const sanitizedKey = storyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const featureBranch = `feature/${sanitizedKey}`;

  db.prepare(
    `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`,
  ).run(id, pipelineId, sanitizedKey, title, description, developer, environmentId, featureBranch, now, now);

  const created = db.prepare(`SELECT * FROM user_stories WHERE id = ?`).get(id);
  res.status(201).json(created);
});

apiRouter.get('/user-stories/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const story = db
      .prepare(
        `SELECT us.*, e.name as environment_name, p.local_repo_path, p.main_branch
         FROM user_stories us
         JOIN environments e ON e.id = us.environment_id
         JOIN pipelines p ON p.id = us.pipeline_id
         WHERE us.id = ?`,
      )
      .get(req.params.id) as {
      id: string;
      feature_branch: string;
      local_repo_path: string;
      main_branch: string;
      [k: string]: unknown;
    } | undefined;

    if (!story) {
      res.status(404).json({ error: 'User story not found' });
      return;
    }

    const metadata = db
      .prepare(`SELECT * FROM user_story_metadata WHERE user_story_id = ? ORDER BY created_at DESC`)
      .all(story.id);

    const diffFiles = await getGitDiffSummary(
      story.local_repo_path,
      `origin/${story.main_branch}`,
      `origin/${story.feature_branch}`,
    );

    res.json({ ...story, metadata, diffFiles });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/user-stories/:id/preview-diff', async (req, res, next) => {
  try {
    const { type, fullName } = req.body as { type: string; fullName: string };
    if (!type || !fullName) {
      res.status(400).json({ error: 'Component type and fullName are required' });
      return;
    }
    const result = await previewStoryComponentDiff(req.params.id, { type, fullName });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/user-stories/:id/commit', (req, res) => {
  const {
    commitMessage = 'Commit metadata changes',
    recreateBranch = false,
    commitAction,
    retrieveComponents,
    destructiveComponents,
    fileChanges,
  } = req.body;
  const db = getDb();
  const story = db.prepare(`SELECT id, pipeline_id FROM user_stories WHERE id = ?`).get(req.params.id) as
    | { id: string; pipeline_id: string }
    | undefined;
  if (!story) {
    res.status(404).json({ error: 'User story not found' });
    return;
  }

  const { jobId } = enqueueJob(
    { jobType: 'COMMIT_STORY', pipelineId: story.pipeline_id, userStoryId: story.id },
    (ctx) =>
      executeCommitUserStory(
        {
          storyId: story.id,
          commitMessage,
          recreateBranch,
          commitAction,
          retrieveComponents,
          destructiveComponents,
          fileChanges,
        },
        ctx,
      ),
  );
  res.json({ jobId });
});

// ---------------- PROMOTIONS ----------------
apiRouter.get('/promotions', (req, res) => {
  const db = getDb();
  const pipelineId = req.query.pipelineId as string | undefined;
  const rows = pipelineId
    ? db
        .prepare(
          `SELECT pr.*, s.name as source_env_name, t.name as target_env_name, t.git_branch as target_branch
           FROM promotions pr
           JOIN environments s ON s.id = pr.source_env_id
           JOIN environments t ON t.id = pr.target_env_id
           WHERE pr.pipeline_id = ?
           ORDER BY pr.created_at DESC`,
        )
        .all(pipelineId)
    : db
        .prepare(
          `SELECT pr.*, s.name as source_env_name, t.name as target_env_name, t.git_branch as target_branch
           FROM promotions pr
           JOIN environments s ON s.id = pr.source_env_id
           JOIN environments t ON t.id = pr.target_env_id
           ORDER BY pr.created_at DESC`,
        )
        .all();
  res.json(rows);
});

apiRouter.get('/promotions/eligible', async (req, res, next) => {
  try {
    const { pipelineId, sourceEnvId, targetEnvId, isBackPromotion } = req.query as Record<string, string>;
    if (!pipelineId || !sourceEnvId || !targetEnvId) {
      res.status(400).json({ error: 'pipelineId, sourceEnvId, targetEnvId are required' });
      return;
    }

    const db = getDb();
    const pipeline = db.prepare(`SELECT local_repo_path FROM pipelines WHERE id = ?`).get(pipelineId) as
      | { local_repo_path: string }
      | undefined;
    const sourceEnv = db.prepare(`SELECT * FROM environments WHERE id = ?`).get(sourceEnvId) as
      | { id: string; git_branch: string }
      | undefined;
    const targetEnv = db.prepare(`SELECT * FROM environments WHERE id = ?`).get(targetEnvId) as
      | { id: string; git_branch: string }
      | undefined;

    if (!pipeline || !sourceEnv || !targetEnv) {
      res.status(404).json({ error: 'Pipeline or environment not found' });
      return;
    }

    const allStories = db
      .prepare(`SELECT * FROM user_stories WHERE pipeline_id = ? AND status != 'DRAFT' ORDER BY created_at ASC`)
      .all(pipelineId) as { id: string; story_key: string; environment_id: string; feature_branch: string; [k: string]: unknown }[];

    const eligible = [];
    const backPromo = isBackPromotion === 'true';

    for (const st of allStories) {
      const inTarget = await isBranchMergedInto(pipeline.local_repo_path, st.feature_branch, targetEnv.git_branch);
      if (!backPromo) {
        if (st.environment_id === sourceEnv.id && !inTarget) {
          eligible.push(st);
        }
      } else {
        const inSource = await isBranchMergedInto(pipeline.local_repo_path, st.feature_branch, sourceEnv.git_branch);
        if (inSource && !inTarget) {
          eligible.push(st);
        }
      }
    }

    res.json(eligible);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/promotions', (req, res) => {
  const {
    pipelineId,
    name,
    sourceEnvId,
    targetEnvId,
    userStoryIds = [],
    isBackPromotion = false,
    testLevel = 'NoTestRun',
    autoMerge = true,
  } = req.body;

  if (!pipelineId || !sourceEnvId || !targetEnvId || !Array.isArray(userStoryIds) || userStoryIds.length === 0) {
    res.status(400).json({ error: 'pipelineId, sourceEnvId, targetEnvId, and at least one userStoryId are required' });
    return;
  }

  const db = getDb();
  const targetEnv = db.prepare(`SELECT name, git_branch FROM environments WHERE id = ?`).get(targetEnvId) as
    | { name: string; git_branch: string }
    | undefined;
  if (!targetEnv) {
    res.status(404).json({ error: 'Target environment not found' });
    return;
  }

  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM promotions WHERE pipeline_id = ?`).get(pipelineId) as {
    cnt: number;
  };
  const seq = String(countRow.cnt + 1).padStart(4, '0');
  const promoKey = isBackPromotion ? `BP-${seq}` : `P-${seq}`;
  const slug = targetEnv.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const promoBranch = isBackPromotion ? `back-promo/${promoKey}-${slug}` : `promotion/${promoKey}-${slug}`;
  const id = newId('promo');
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO promotions (id, pipeline_id, promotion_key, name, source_env_id, target_env_id, promotion_branch, is_back_promotion, test_level, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`,
  ).run(
    id,
    pipelineId,
    promoKey,
    name || `${isBackPromotion ? 'Back-Promote' : 'Promote'} to ${targetEnv.name}`,
    sourceEnvId,
    targetEnvId,
    promoBranch,
    isBackPromotion ? 1 : 0,
    testLevel,
    now,
    now,
  );

  userStoryIds.forEach((usId: string, idx: number) => {
    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status)
       VALUES (?, ?, ?, ?, 'PENDING')`,
    ).run(newId('ps'), id, usId, idx + 1);
  });

  let jobId: string | null = null;
  if (autoMerge) {
    const job = enqueueJob(
      { jobType: 'BUILD_PROMOTION', pipelineId, promotionId: id },
      (ctx) => executeBuildPromotionBranch(id, ctx),
    );
    jobId = job.jobId;
  }

  const promotion = db.prepare(`SELECT * FROM promotions WHERE id = ?`).get(id);
  res.status(201).json({ promotion, jobId });
});

apiRouter.get('/promotions/:id', (req, res) => {
  const db = getDb();
  const promo = db
    .prepare(
      `SELECT pr.*, s.name as source_env_name, s.git_branch as source_branch, t.name as target_env_name, t.git_branch as target_branch
       FROM promotions pr
       JOIN environments s ON s.id = pr.source_env_id
       JOIN environments t ON t.id = pr.target_env_id
       WHERE pr.id = ?`,
    )
    .get(req.params.id) as { delta_summary_json?: string | null; [k: string]: unknown } | undefined;

  if (!promo) {
    res.status(404).json({ error: 'Promotion not found' });
    return;
  }

  const stories = db
    .prepare(
      `SELECT ps.merge_order, ps.merge_status, us.*
       FROM promotion_stories ps
       JOIN user_stories us ON us.id = ps.user_story_id
       WHERE ps.promotion_id = ?
       ORDER BY ps.merge_order ASC`,
    )
    .all(req.params.id);

  const conflicts = db
    .prepare(`SELECT * FROM promotion_conflicts WHERE promotion_id = ? ORDER BY created_at ASC`)
    .all(req.params.id);

  const jobs = db
    .prepare(`SELECT * FROM jobs WHERE promotion_id = ? ORDER BY created_at DESC LIMIT 10`)
    .all(req.params.id);

  res.json({
    ...promo,
    deltaSummary: promo.delta_summary_json ? JSON.parse(promo.delta_summary_json) : null,
    stories,
    conflicts,
    jobs,
  });
});

apiRouter.post('/promotions/:id/merge', (req, res) => {
  const db = getDb();
  const promo = db.prepare(`SELECT id, pipeline_id FROM promotions WHERE id = ?`).get(req.params.id) as
    | { id: string; pipeline_id: string }
    | undefined;
  if (!promo) {
    res.status(404).json({ error: 'Promotion not found' });
    return;
  }
  const { jobId } = enqueueJob(
    { jobType: 'BUILD_PROMOTION', pipelineId: promo.pipeline_id, promotionId: promo.id },
    (ctx) => executeBuildPromotionBranch(promo.id, ctx),
  );
  res.json({ jobId });
});

apiRouter.post('/promotions/:id/resolve-conflicts', (req, res) => {
  const { resolutions } = req.body as {
    resolutions: { conflictId: string; resolvedContent: string }[];
  };
  const db = getDb();
  const promo = db.prepare(`SELECT id, pipeline_id FROM promotions WHERE id = ?`).get(req.params.id) as
    | { id: string; pipeline_id: string }
    | undefined;
  if (!promo) {
    res.status(404).json({ error: 'Promotion not found' });
    return;
  }
  if (!Array.isArray(resolutions) || resolutions.length === 0) {
    res.status(400).json({ error: 'resolutions array is required' });
    return;
  }
  const { jobId } = enqueueJob(
    { jobType: 'RESOLVE_CONFLICT', pipelineId: promo.pipeline_id, promotionId: promo.id },
    (ctx) => executeResolveConflictsAndContinue(promo.id, resolutions, ctx),
  );
  res.json({ jobId });
});

apiRouter.post('/promotions/:id/validate', (req, res) => {
  const db = getDb();
  const promo = db.prepare(`SELECT id, pipeline_id FROM promotions WHERE id = ?`).get(req.params.id) as
    | { id: string; pipeline_id: string }
    | undefined;
  if (!promo) {
    res.status(404).json({ error: 'Promotion not found' });
    return;
  }
  const { jobId } = enqueueJob(
    { jobType: 'VALIDATE_DEPLOY', pipelineId: promo.pipeline_id, promotionId: promo.id },
    (ctx) => executeDeployPromotion(promo.id, true, ctx),
  );
  res.json({ jobId });
});

apiRouter.post('/promotions/:id/deploy', (req, res) => {
  const db = getDb();
  const promo = db.prepare(`SELECT id, pipeline_id FROM promotions WHERE id = ?`).get(req.params.id) as
    | { id: string; pipeline_id: string }
    | undefined;
  if (!promo) {
    res.status(404).json({ error: 'Promotion not found' });
    return;
  }
  const { jobId } = enqueueJob(
    { jobType: 'DEPLOY', pipelineId: promo.pipeline_id, promotionId: promo.id },
    (ctx) => executeDeployPromotion(promo.id, false, ctx),
  );
  res.json({ jobId });
});

// ---------------- JOBS ----------------
apiRouter.get('/jobs', (_req, res) => {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM jobs ORDER BY created_at DESC LIMIT 40`).all();
  res.json(rows);
});

apiRouter.get('/jobs/:id', (req, res) => {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(req.params.id) as
    | { logs_json: string; result_json: string | null; [k: string]: unknown }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json({
    ...row,
    logs: JSON.parse(row.logs_json || '[]'),
    result: row.result_json ? JSON.parse(row.result_json) : null,
  });
});
