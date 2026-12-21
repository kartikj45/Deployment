import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import jsforce, { Connection } from 'jsforce';
import { decryptSecret } from '../db/crypto.js';

export interface OrgRecord {
  id: string;
  name: string;
  org_id: string | null;
  instance_url: string | null;
  login_url: string;
  username: string | null;
  org_type: string;
  auth_method: string;
  encrypted_secret: string | null;
}

export interface OrgSecretPayload {
  sfdxAuthUrl?: string;
  username?: string;
  password?: string;
  securityToken?: string;
  refreshToken?: string;
  accessToken?: string;
  clientId?: string;
  clientSecret?: string;
  instanceUrl?: string;
}

export interface MetadataItem {
  type: string;
  fullName: string;
  fileName: string;
  lastModifiedByName?: string;
  lastModifiedDate?: string;
}

export interface DeployOptions {
  checkOnly: boolean;
  testLevel: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests' | 'RunAllTestsInOrg';
  runTests?: string[];
  apiVersion?: string;
}

export interface DeployResultSummary {
  id: string;
  success: boolean;
  status: string;
  checkOnly: boolean;
  numberComponentsDeployed: number;
  numberComponentsTotal: number;
  numberComponentErrors: number;
  numberTestsCompleted: number;
  numberTestsTotal: number;
  numberTestErrors: number;
  componentFailures: { fullName: string; problem: string; componentType?: string }[];
  testFailures: { name: string; methodName: string; message: string }[];
}

function parseSecret(org: OrgRecord): OrgSecretPayload {
  const raw = decryptSecret(org.encrypted_secret);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as OrgSecretPayload;
  } catch {
    return {};
  }
}

export function parseSfdxAuthUrl(sfdxAuthUrl: string): {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  instanceUrl: string;
} {
  // Format: force://<clientId>:<clientSecret>:<refreshToken>@<instanceHost>
  const trimmed = sfdxAuthUrl.trim();
  const withoutProto = trimmed.replace(/^force:\/\//i, '');
  const atIdx = withoutProto.lastIndexOf('@');
  if (atIdx === -1) {
    throw new Error('Invalid SFDX Auth URL format. Expected force://clientId:secret:refreshToken@instance');
  }
  const creds = withoutProto.slice(0, atIdx);
  const host = withoutProto.slice(atIdx + 1);
  const parts = creds.split(':');
  if (parts.length < 3) {
    throw new Error('Invalid SFDX Auth URL credentials section');
  }
  const clientId = parts[0] || 'PlatformCLI';
  const clientSecret = parts[1] || '';
  const refreshToken = parts.slice(2).join(':');
  const instanceUrl = host.startsWith('http') ? host : `https://${host}`;
  return { clientId, clientSecret, refreshToken, instanceUrl };
}

const connectionCache = new Map<string, { conn: Connection; expiresAt: number }>();
const metadataListCache = new Map<string, { items: MetadataItem[]; expiresAt: number }>();

export async function connectToSalesforce(org: OrgRecord, forceRefresh = false): Promise<Connection> {
  const cached = connectionCache.get(org.id);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.conn;
  }

  const secret = parseSecret(org);
  const apiVersion = '62.0';
  let conn: Connection;

  if (org.auth_method === 'SFDX_AUTH_URL' && secret.sfdxAuthUrl) {
    const parsed = parseSfdxAuthUrl(secret.sfdxAuthUrl);
    conn = new jsforce.Connection({
      oauth2: {
        loginUrl: org.login_url || 'https://login.salesforce.com',
        clientId: parsed.clientId,
        clientSecret: parsed.clientSecret,
      },
      instanceUrl: parsed.instanceUrl,
      refreshToken: parsed.refreshToken,
      version: apiVersion,
    });
    await conn.identity();
  } else if (org.auth_method === 'OAUTH2' && secret.refreshToken) {
    conn = new jsforce.Connection({
      oauth2: {
        loginUrl: org.login_url || 'https://test.salesforce.com',
        clientId: secret.clientId || '',
        clientSecret: secret.clientSecret || '',
      },
      instanceUrl: secret.instanceUrl || org.instance_url || undefined,
      refreshToken: secret.refreshToken,
      accessToken: secret.accessToken,
      version: apiVersion,
    });
    await conn.identity();
  } else if (org.auth_method === 'CREDENTIALS' && secret.username && secret.password) {
    conn = new jsforce.Connection({
      loginUrl: org.login_url || 'https://test.salesforce.com',
      version: apiVersion,
    });
    await conn.login(secret.username, `${secret.password}${secret.securityToken ?? ''}`);
  } else {
    throw new Error(`Org "${org.name}" is in ${org.auth_method} mode and has no live Salesforce credentials configured.`);
  }

  connectionCache.set(org.id, { conn, expiresAt: Date.now() + 10 * 60_000 });
  return conn;
}

export async function verifyOrgConnection(org: OrgRecord): Promise<{
  ok: boolean;
  orgId?: string;
  instanceUrl?: string;
  username?: string;
  error?: string;
}> {
  if (org.auth_method === 'DEMO') {
    return {
      ok: true,
      orgId: org.org_id || '00D000000000001AAA',
      instanceUrl: org.instance_url || 'https://demo-sandbox.my.salesforce.com',
      username: org.username || `${org.name.toLowerCase().replace(/\s+/g, '.')}@copadogit.demo`,
    };
  }
  try {
    const conn = await connectToSalesforce(org);
    const id = await conn.identity();
    return {
      ok: true,
      orgId: id.organization_id,
      instanceUrl: conn.instanceUrl,
      username: id.username,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const DEFAULT_METADATA_TYPES = [
  'ApexClass',
  'ApexTrigger',
  'LightningComponentBundle',
  'CustomObject',
  'CustomField',
  'Flow',
  'Profile',
  'PermissionSet',
  'CustomLabels',
  'Layout',
  'FlexiPage',
];

export async function listOrgMetadata(
  org: OrgRecord,
  repoDir?: string,
  forceRefresh = false,
): Promise<MetadataItem[]> {
  if (org.auth_method === 'DEMO') {
    return listLocalRepoMetadata(repoDir);
  }

  const cached = metadataListCache.get(org.id);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }

  const conn = await connectToSalesforce(org, forceRefresh);
  const queries = DEFAULT_METADATA_TYPES.map((type) => ({ type }));
  const chunks: { type: string }[][] = [];
  for (let i = 0; i < queries.length; i += 3) {
    chunks.push(queries.slice(i, i + 3));
  }

  const chunkResults = await Promise.all(chunks.map((c) => conn.metadata.list(c, '62.0')));
  const results: MetadataItem[] = [];
  for (const res of chunkResults) {
    const arr = Array.isArray(res) ? res : res ? [res] : [];
    for (const item of arr) {
      if (!item || !item.fullName) continue;
      results.push({
        type: item.type,
        fullName: item.fullName,
        fileName: item.fileName,
        lastModifiedByName: item.lastModifiedByName,
        lastModifiedDate: item.lastModifiedDate,
      });
    }
  }

  const sorted = results.sort((a, b) =>
    `${a.type}:${a.fullName}`.localeCompare(`${b.type}:${b.fullName}`),
  );
  metadataListCache.set(org.id, { items: sorted, expiresAt: Date.now() + 15 * 60_000 });
  return sorted;
}

export function listLocalRepoMetadata(repoDir?: string): MetadataItem[] {
  if (!repoDir || !fs.existsSync(repoDir)) return [];
  const defaultDir = path.join(repoDir, 'force-app', 'main', 'default');
  if (!fs.existsSync(defaultDir)) return [];

  const items: MetadataItem[] = [];
  const scan = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        scan(abs, rel);
      } else if (!entry.name.endsWith('.cls-meta.xml') && !entry.name.endsWith('.trigger-meta.xml')) {
        const parts = rel.split('/');
        const folder = parts[0];
        let type = 'Metadata';
        let fullName = entry.name;
        if (folder === 'classes' && entry.name.endsWith('.cls')) {
          type = 'ApexClass';
          fullName = entry.name.replace('.cls', '');
        } else if (folder === 'triggers' && entry.name.endsWith('.trigger')) {
          type = 'ApexTrigger';
          fullName = entry.name.replace('.trigger', '');
        } else if (folder === 'profiles') {
          type = 'Profile';
          fullName = entry.name.replace('.profile-meta.xml', '');
        } else if (folder === 'permissionsets') {
          type = 'PermissionSet';
          fullName = entry.name.replace('.permissionset-meta.xml', '');
        } else if (folder === 'labels') {
          type = 'CustomLabels';
          fullName = entry.name.replace('.labels-meta.xml', '');
        } else if (folder === 'flows') {
          type = 'Flow';
          fullName = entry.name.replace('.flow-meta.xml', '');
        } else if (folder === 'objects' && rel.includes('/fields/')) {
          type = 'CustomField';
          fullName = `${parts[1]}.${entry.name.replace('.field-meta.xml', '')}`;
        } else if (folder === 'lwc') {
          type = 'LightningComponentBundle';
          fullName = parts[1];
        }
        items.push({
          type,
          fullName,
          fileName: `force-app/main/default/${rel}`,
          lastModifiedByName: 'Local Repo',
        });
      }
    }
  };
  scan(defaultDir, '');
  return items;
}

export async function retrieveMetadataToSfdxDir(
  org: OrgRecord,
  selected: { type: string; fullName: string }[],
  repoWorktreeDir: string,
  log?: (msg: string) => void,
): Promise<string[]> {
  if (org.auth_method === 'DEMO') {
    throw new Error('Demo orgs do not connect to live Salesforce; use inline file edits or connect a real Salesforce org.');
  }

  const conn = await connectToSalesforce(org);
  const byType = new Map<string, string[]>();
  for (const item of selected) {
    if (!byType.has(item.type)) byType.set(item.type, []);
    byType.get(item.type)!.push(item.fullName);
  }

  const types = Array.from(byType.entries()).map(([name, members]) => ({ name, members }));
  log?.(`Retrieving ${selected.length} components from ${org.name}...`);

  const retrieveResult = await conn.metadata.retrieve({
    apiVersion: 62.0,
    singlePackage: true,
    unpackaged: {
      types,
      version: '62.0',
    } as unknown as NonNullable<Parameters<typeof conn.metadata.retrieve>[0]['unpackaged']>,
  }).complete();

  if (!retrieveResult.zipFile) {
    throw new Error('Salesforce retrieve returned no zip payload');
  }

  const zipBuf = Buffer.from(retrieveResult.zipFile, 'base64');
  const zip = new AdmZip(zipBuf);
  const writtenFiles: string[] = [];
  const defaultTarget = path.join(repoWorktreeDir, 'force-app', 'main', 'default');

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || entry.entryName === 'package.xml') continue;
    const norm = entry.entryName.replace(/^unpackaged\//, '');
    if (norm.startsWith('objects/') && norm.endsWith('.object')) {
      const objName = path.basename(norm, '.object');
      const splitFiles = splitCustomObjectXmlToSfdx(
        defaultTarget,
        objName,
        entry.getData().toString('utf8'),
      );
      for (const absPath of splitFiles) {
        writtenFiles.push(path.relative(repoWorktreeDir, absPath).replace(/\\/g, '/'));
      }
    } else {
      const dest = mapMetadataZipPathToSfdx(defaultTarget, norm);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.getData());
      writtenFiles.push(path.relative(repoWorktreeDir, dest).replace(/\\/g, '/'));
    }
  }

  log?.(`Retrieved ${writtenFiles.length} file(s) into SFDX source tree.`);
  return writtenFiles;
}

const orgFileCache = new Map<
  string,
  { files: { path: string; content: string }[]; expiresAt: number }
>();

export async function retrieveSingleMetadataFiles(
  org: OrgRecord,
  component: { type: string; fullName: string },
  repoDir?: string,
  forceRefresh = false,
): Promise<{ path: string; content: string }[]> {
  const cacheKey = `${org.id}::${component.type}::${component.fullName}`;
  const cached = orgFileCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.files;
  }

  if (org.auth_method === 'DEMO') {
    if (!repoDir || !fs.existsSync(repoDir)) return [];
    const results: { path: string; content: string }[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else {
          const rel = path.relative(repoDir, abs).replace(/\\/g, '/');
          const member = component.fullName.includes('.')
            ? component.fullName.split('.')[1]
            : component.fullName;
          if (rel.includes(member)) {
            results.push({ path: rel, content: fs.readFileSync(abs, 'utf8') });
          }
        }
      }
    };
    walk(path.join(repoDir, 'force-app', 'main', 'default'));
    return results;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odapoc-org-file-'));
  try {
    const written = await retrieveMetadataToSfdxDir(org, [component], tmpDir);
    const files = written.map((relPath) => ({
      path: relPath,
      content: fs.readFileSync(path.join(tmpDir, relPath), 'utf8'),
    }));
    orgFileCache.set(cacheKey, { files, expiresAt: Date.now() + 5 * 60_000 });
    return files;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const OBJECT_SUBFOLDER_SPECS: Array<{
  xmlTag: string;
  folder: string;
  rootElement: string;
  ext: string;
}> = [
  { xmlTag: 'fields', folder: 'fields', rootElement: 'CustomField', ext: '.field-meta.xml' },
  { xmlTag: 'validationRules', folder: 'validationRules', rootElement: 'ValidationRule', ext: '.validationRule-meta.xml' },
  { xmlTag: 'listViews', folder: 'listViews', rootElement: 'ListView', ext: '.listView-meta.xml' },
  { xmlTag: 'recordTypes', folder: 'recordTypes', rootElement: 'RecordType', ext: '.recordType-meta.xml' },
  { xmlTag: 'webLinks', folder: 'webLinks', rootElement: 'WebLink', ext: '.webLink-meta.xml' },
  { xmlTag: 'businessProcesses', folder: 'businessProcesses', rootElement: 'BusinessProcess', ext: '.businessProcess-meta.xml' },
  { xmlTag: 'compactLayouts', folder: 'compactLayouts', rootElement: 'CompactLayout', ext: '.compactLayout-meta.xml' },
  { xmlTag: 'fieldSets', folder: 'fieldSets', rootElement: 'FieldSet', ext: '.fieldSet-meta.xml' },
];

function splitCustomObjectXmlToSfdx(
  defaultDir: string,
  objName: string,
  objectXml: string,
): string[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
  });
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    format: true,
    indentBy: '    ',
    suppressEmptyNode: false,
  });

  const parsed = parser.parse(objectXml) as { CustomObject?: Record<string, unknown> };
  const root = parsed.CustomObject || {};
  const objDir = path.join(defaultDir, 'objects', objName);
  const written: string[] = [];
  const handledTags = new Set(OBJECT_SUBFOLDER_SPECS.map((s) => s.xmlTag));

  for (const spec of OBJECT_SUBFOLDER_SPECS) {
    const raw = root[spec.xmlTag];
    if (!raw) continue;
    const list = (Array.isArray(raw) ? raw : [raw]) as Record<string, unknown>[];
    for (const item of list) {
      const fullName = item?.fullName;
      if (!fullName) continue;
      const dest = path.join(objDir, spec.folder, `${String(fullName)}${spec.ext}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const xmlBody = builder.build({
        [spec.rootElement]: {
          '@_xmlns': 'http://soap.sforce.com/2006/04/metadata',
          ...item,
        },
      });
      fs.writeFileSync(dest, `<?xml version="1.0" encoding="UTF-8"?>\n${xmlBody}`, 'utf8');
      written.push(dest);
    }
  }

  // Write object-meta.xml if top-level CustomObject properties exist (label, deploymentStatus, etc.)
  const topLevelProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(root)) {
    if (!k.startsWith('@_') && !handledTags.has(k)) {
      topLevelProps[k] = v;
    }
  }
  if (Object.keys(topLevelProps).length > 0) {
    const objMetaDest = path.join(objDir, `${objName}.object-meta.xml`);
    fs.mkdirSync(path.dirname(objMetaDest), { recursive: true });
    const xmlBody = builder.build({
      CustomObject: {
        '@_xmlns': 'http://soap.sforce.com/2006/04/metadata',
        ...topLevelProps,
      },
    });
    fs.writeFileSync(objMetaDest, `<?xml version="1.0" encoding="UTF-8"?>\n${xmlBody}`, 'utf8');
    written.push(objMetaDest);
  }

  return written;
}

function mapMetadataZipPathToSfdx(defaultDir: string, mdPath: string): string {
  const parts = mdPath.split('/');
  const folder = parts[0];
  const rest = parts.slice(1).join('/');

  const singleFileFolders: Record<string, string> = {
    profiles: '.profile',
    permissionsets: '.permissionset',
    permissionsetgroups: '.permissionsetgroup',
    flows: '.flow',
    labels: '.labels',
    layouts: '.layout',
    tabs: '.tab',
    applications: '.app',
    flexipages: '.flexipage',
    customMetadata: '.md',
    quickActions: '.quickAction',
    remoteSiteSettings: '.remoteSite',
    namedCredentials: '.namedCredential',
    globalValueSets: '.globalValueSet',
  };

  const ext = singleFileFolders[folder];
  if (ext && rest.endsWith(ext)) {
    return path.join(defaultDir, folder, `${rest}-meta.xml`);
  }
  return path.join(defaultDir, mdPath);
}

export async function deployDeltaZipToOrg(
  org: OrgRecord,
  zipPath: string,
  options: DeployOptions,
  log?: (msg: string) => void,
): Promise<DeployResultSummary> {
  if (org.auth_method === 'DEMO') {
    const modeLabel = options.checkOnly ? 'Validation (Dry-Run)' : 'Deployment';
    log?.(`[DEMO MODE] Simulating Salesforce ${modeLabel} to ${org.name}...`);
    await new Promise((r) => setTimeout(r, 700));
    log?.(`[DEMO MODE] Test Level: ${options.testLevel}`);
    await new Promise((r) => setTimeout(r, 700));
    log?.(`[DEMO MODE] ${modeLabel} succeeded on ${org.name}.`);
    return {
      id: `0AfDEMO${Date.now().toString().slice(-8)}`,
      success: true,
      status: 'Succeeded',
      checkOnly: options.checkOnly,
      numberComponentsDeployed: 1,
      numberComponentsTotal: 1,
      numberComponentErrors: 0,
      numberTestsCompleted: options.testLevel === 'NoTestRun' ? 0 : 4,
      numberTestsTotal: options.testLevel === 'NoTestRun' ? 0 : 4,
      numberTestErrors: 0,
      componentFailures: [],
      testFailures: [],
    };
  }

  const conn = await connectToSalesforce(org);
  const zipStream = fs.createReadStream(zipPath);

  log?.(`Uploading delta package to ${org.name} (checkOnly=${options.checkOnly}, testLevel=${options.testLevel})...`);

  const deployOpts: Record<string, unknown> = {
    checkOnly: options.checkOnly,
    testLevel: options.testLevel,
    rollbackOnError: true,
    singlePackage: true,
  };
  if (options.testLevel === 'RunSpecifiedTests' && options.runTests && options.runTests.length > 0) {
    deployOpts.runTests = options.runTests;
  }

  const asyncResult = await conn.metadata.deploy(zipStream, deployOpts);

  const deployId = asyncResult.id;
  log?.(`Salesforce Async Deploy ID: ${deployId}`);

  // Poll until done
  let lastProgress = '';
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const statusRes = await conn.metadata.checkDeployStatus(deployId, true);
    const prog = `Status=${statusRes.status} | Components ${statusRes.numberComponentsDeployed}/${statusRes.numberComponentsTotal} | Tests ${statusRes.numberTestsCompleted}/${statusRes.numberTestsTotal}`;
    if (prog !== lastProgress) {
      log?.(prog);
      lastProgress = prog;
    }

    if (statusRes.done) {
      const details = statusRes.details as {
        componentFailures?: Array<{ fullName: string; problem: string; componentType?: string }> | { fullName: string; problem: string; componentType?: string };
        runTestResult?: {
          failures?: Array<{ name: string; methodName: string; message: string }> | { name: string; methodName: string; message: string };
        };
      } | undefined;

      const compFails = details?.componentFailures
        ? Array.isArray(details.componentFailures)
          ? details.componentFailures
          : [details.componentFailures]
        : [];
      const testFails = details?.runTestResult?.failures
        ? Array.isArray(details.runTestResult.failures)
          ? details.runTestResult.failures
          : [details.runTestResult.failures]
        : [];

      return {
        id: deployId,
        success: Boolean(statusRes.success),
        status: String(statusRes.status),
        checkOnly: options.checkOnly,
        numberComponentsDeployed: Number(statusRes.numberComponentsDeployed ?? 0),
        numberComponentsTotal: Number(statusRes.numberComponentsTotal ?? 0),
        numberComponentErrors: Number(statusRes.numberComponentErrors ?? 0),
        numberTestsCompleted: Number(statusRes.numberTestsCompleted ?? 0),
        numberTestsTotal: Number(statusRes.numberTestsTotal ?? 0),
        numberTestErrors: Number(statusRes.numberTestErrors ?? 0),
        componentFailures: compFails.map((f) => ({
          fullName: f.fullName,
          problem: f.problem,
          componentType: f.componentType,
        })),
        testFailures: testFails.map((f) => ({
          name: f.name,
          methodName: f.methodName,
          message: f.message,
        })),
      };
    }

    await new Promise((r) => setTimeout(r, 2500));
  }
}
