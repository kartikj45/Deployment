import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { runGit } from '../git/gitEngine.js';

export interface DeltaComponent {
  metadataType: string;
  member: string;
  filePath: string;
  action: 'ADD' | 'MODIFY' | 'DELETE' | 'SELECTIVE_COMMIT';
}

export interface DeltaPackageResult {
  fromRef: string;
  toRef: string;
  outputDir: string;
  zipPath: string;
  packageXml: string;
  destructiveXml: string | null;
  components: DeltaComponent[];
  totalAddedOrModified: number;
  totalDeleted: number;
}

const FOLDER_TO_METADATA_TYPE: Record<string, { type: string; stripSuffixes: string[]; bundle?: boolean }> = {
  classes: { type: 'ApexClass', stripSuffixes: ['.cls-meta.xml', '.cls'] },
  triggers: { type: 'ApexTrigger', stripSuffixes: ['.trigger-meta.xml', '.trigger'] },
  pages: { type: 'ApexPage', stripSuffixes: ['.page-meta.xml', '.page'] },
  components: { type: 'ApexComponent', stripSuffixes: ['.component-meta.xml', '.component'] },
  lwc: { type: 'LightningComponentBundle', stripSuffixes: [], bundle: true },
  aura: { type: 'AuraDefinitionBundle', stripSuffixes: [], bundle: true },
  flows: { type: 'Flow', stripSuffixes: ['.flow-meta.xml'] },
  profiles: { type: 'Profile', stripSuffixes: ['.profile-meta.xml'] },
  permissionsets: { type: 'PermissionSet', stripSuffixes: ['.permissionset-meta.xml'] },
  permissionsetgroups: { type: 'PermissionSetGroup', stripSuffixes: ['.permissionsetgroup-meta.xml'] },
  labels: { type: 'CustomLabels', stripSuffixes: ['.labels-meta.xml'] },
  layouts: { type: 'Layout', stripSuffixes: ['.layout-meta.xml'] },
  staticresources: { type: 'StaticResource', stripSuffixes: ['.resource-meta.xml', '.resource'] },
  tabs: { type: 'CustomTab', stripSuffixes: ['.tab-meta.xml'] },
  applications: { type: 'CustomApplication', stripSuffixes: ['.app-meta.xml'] },
  flexipages: { type: 'FlexiPage', stripSuffixes: ['.flexipage-meta.xml'] },
  customMetadata: { type: 'CustomMetadata', stripSuffixes: ['.md-meta.xml'] },
  quickActions: { type: 'QuickAction', stripSuffixes: ['.quickAction-meta.xml'] },
  remoteSiteSettings: { type: 'RemoteSiteSetting', stripSuffixes: ['.remoteSite-meta.xml'] },
  namedCredentials: { type: 'NamedCredential', stripSuffixes: ['.namedCredential-meta.xml', '.namedCredential'] },
  globalValueSets: { type: 'GlobalValueSet', stripSuffixes: ['.globalValueSet-meta.xml', '.globalValueSet'] },
  workflows: { type: 'Workflow', stripSuffixes: ['.workflow-meta.xml', '.workflow'] },
  sharingRules: { type: 'SharingRules', stripSuffixes: ['.sharingRules-meta.xml', '.sharingRules'] },
  assignmentRules: { type: 'AssignmentRules', stripSuffixes: ['.assignmentRules-meta.xml', '.assignmentRules'] },
  autoResponseRules: { type: 'AutoResponseRules', stripSuffixes: ['.autoResponseRules-meta.xml', '.autoResponseRules'] },
  escalationRules: { type: 'EscalationRules', stripSuffixes: ['.escalationRules-meta.xml', '.escalationRules'] },
  matchingRules: { type: 'MatchingRules', stripSuffixes: ['.matchingRule-meta.xml', '.matchingRule'] },
  duplicateRules: { type: 'DuplicateRule', stripSuffixes: ['.duplicateRule-meta.xml', '.duplicateRule'] },
  standardValueSets: { type: 'StandardValueSet', stripSuffixes: ['.standardValueSet-meta.xml', '.standardValueSet'] },
};

function mapFilePathToComponent(
  filePath: string,
  action: 'ADD' | 'MODIFY' | 'DELETE',
): DeltaComponent | null {
  const norm = filePath.replace(/\\/g, '/');
  // Match SFDX paths like force-app/main/default/<folder>/...
  const marker = '/default/';
  const idx = norm.indexOf(marker);
  if (idx === -1) return null;

  const rel = norm.slice(idx + marker.length);
  const parts = rel.split('/');
  if (parts.length < 2) return null;

  const folder = parts[0];

  // Special handling for objects/<Obj>.object (Metadata API format) and objects/<Obj>/fields/<Field>.field-meta.xml (SFDX format)
  if (folder === 'objects') {
    if (parts.length === 2 && parts[1].endsWith('.object')) {
      const objName = parts[1].replace('.object', '');
      return { metadataType: 'CustomObject', member: objName, filePath: norm, action };
    }
    const objName = parts[1];
    if (parts.length === 3 && parts[2].endsWith('.object-meta.xml')) {
      return { metadataType: 'CustomObject', member: objName, filePath: norm, action };
    }
    if (parts.length >= 4 && parts[2] === 'fields' && parts[3].endsWith('.field-meta.xml')) {
      const fieldName = parts[3].replace('.field-meta.xml', '');
      return { metadataType: 'CustomField', member: `${objName}.${fieldName}`, filePath: norm, action };
    }
    if (parts.length >= 4 && parts[2] === 'validationRules' && parts[3].endsWith('.validationRule-meta.xml')) {
      const vrName = parts[3].replace('.validationRule-meta.xml', '');
      return { metadataType: 'ValidationRule', member: `${objName}.${vrName}`, filePath: norm, action };
    }
    if (parts.length >= 4 && parts[2] === 'listViews' && parts[3].endsWith('.listView-meta.xml')) {
      const lvName = parts[3].replace('.listView-meta.xml', '');
      return { metadataType: 'ListView', member: `${objName}.${lvName}`, filePath: norm, action };
    }
    if (parts.length >= 4 && parts[2] === 'recordTypes' && parts[3].endsWith('.recordType-meta.xml')) {
      const rtName = parts[3].replace('.recordType-meta.xml', '');
      return { metadataType: 'RecordType', member: `${objName}.${rtName}`, filePath: norm, action };
    }
    return null;
  }

  const mapping = FOLDER_TO_METADATA_TYPE[folder];
  if (!mapping) return null;

  if (mapping.bundle) {
    return { metadataType: mapping.type, member: parts[1], filePath: norm, action };
  }

  let fileName = parts.slice(1).join('/');
  for (const suffix of mapping.stripSuffixes) {
    if (fileName.endsWith(suffix)) {
      fileName = fileName.slice(0, -suffix.length);
      break;
    }
  }
  return { metadataType: mapping.type, member: fileName, filePath: norm, action };
}

function buildPackageXml(grouped: Map<string, Set<string>>, apiVersion = '62.0'): string {
  const typesXml = Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, members]) => {
      const membersXml = Array.from(members)
        .sort()
        .map((m) => `        <members>${escapeXml(m)}</members>`)
        .join('\n');
      return `    <types>\n${membersXml}\n        <name>${escapeXml(type)}</name>\n    </types>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${typesXml}\n    <version>${apiVersion}</version>\n</Package>\n`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function readDestructiveManifest(
  repoDir: string,
  ref: string,
): Promise<{ metadataType: string; member: string }[]> {
  const res = await runGit(repoDir, ['show', `${ref}:.copado/destructive-changes.json`], true);
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const OBJECT_SUBTAG_TO_TYPE: Record<string, string> = {
  fields: 'CustomField',
  validationRules: 'ValidationRule',
  listViews: 'ListView',
  recordTypes: 'RecordType',
  webLinks: 'WebLink',
  businessProcesses: 'BusinessProcess',
  compactLayouts: 'CompactLayout',
  fieldSets: 'FieldSet',
};

async function extractObjectSubComponents(
  repoDir: string,
  fromRef: string,
  toRef: string,
  filePath: string,
  objName: string,
): Promise<DeltaComponent[] | null> {
  try {
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const fromShow = await runGit(repoDir, ['show', `${fromRef}:${filePath}`], true);
    const toShow = await runGit(repoDir, ['show', `${toRef}:${filePath}`], true);
    if (toShow.exitCode !== 0 || !toShow.stdout.trim()) return null;

    const fromObj =
      fromShow.exitCode === 0 && fromShow.stdout.trim()
        ? ((parser.parse(fromShow.stdout) as { CustomObject?: Record<string, unknown> }).CustomObject ?? {})
        : {};
    const toObj =
      (parser.parse(toShow.stdout) as { CustomObject?: Record<string, unknown> }).CustomObject ?? {};

    const results: DeltaComponent[] = [];
    for (const [tag, mdType] of Object.entries(OBJECT_SUBTAG_TO_TYPE)) {
      const fromItems = (Array.isArray(fromObj[tag]) ? fromObj[tag] : fromObj[tag] ? [fromObj[tag]] : []) as Record<string, unknown>[];
      const toItems = (Array.isArray(toObj[tag]) ? toObj[tag] : toObj[tag] ? [toObj[tag]] : []) as Record<string, unknown>[];

      const fromMap = new Map<string, string>();
      for (const item of fromItems) {
        if (item?.fullName) fromMap.set(String(item.fullName), JSON.stringify(item));
      }
      for (const item of toItems) {
        if (!item?.fullName) continue;
        const name = String(item.fullName);
        const serialized = JSON.stringify(item);
        if (!fromMap.has(name)) {
          results.push({ metadataType: mdType, member: `${objName}.${name}`, filePath, action: 'ADD' });
        } else if (fromMap.get(name) !== serialized) {
          results.push({ metadataType: mdType, member: `${objName}.${name}`, filePath, action: 'MODIFY' });
        }
      }
    }

    // Check if top-level CustomObject attributes (e.g. label, deploymentStatus) exist
    const topLevelKeys = Object.keys(toObj).filter((k) => !k.startsWith('@_') && !OBJECT_SUBTAG_TO_TYPE[k]);
    if (topLevelKeys.length > 0 || results.length === 0) {
      return null;
    }
    return results;
  } catch {
    return null;
  }
}

/**
 * Generates an SFDX delta package between `fromRef` (e.g. origin/env/int) and `toRef` (e.g. HEAD on promotion branch).
 * Produces package.xml, destructiveChangesPost.xml (if deletions exist), copied SFDX delta files, and a zip archive.
 */
export async function generateDeltaPackage(
  repoDir: string,
  fromRef: string,
  toRef: string,
  outputDir: string,
  apiVersion = '62.0',
): Promise<DeltaPackageResult> {
  try {
    fs.rmSync(outputDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // ignore cleanup lock
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const diffRes = await runGit(repoDir, ['diff', '--name-status', `${fromRef}..${toRef}`]);
  const lines = diffRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const components: DeltaComponent[] = [];
  const addModifyMap = new Map<string, Set<string>>();
  const deleteMap = new Map<string, Set<string>>();
  const filesToCopy = new Set<string>();

  // Load Copado destructive changes manifest diff (entries added between fromRef and toRef)
  const fromDestructive = await readDestructiveManifest(repoDir, fromRef);
  const toDestructive = await readDestructiveManifest(repoDir, toRef);
  const fromSet = new Set(fromDestructive.map((d) => `${d.metadataType}:${d.member}`));
  const newDestructive = toDestructive.filter((d) => !fromSet.has(`${d.metadataType}:${d.member}`));
  const objectsWithFieldDeletes = new Set(
    newDestructive
      .filter((d) => d.member.includes('.'))
      .map((d) => d.member.split('.')[0]),
  );

  for (const d of newDestructive) {
    if (!deleteMap.has(d.metadataType)) deleteMap.set(d.metadataType, new Set());
    deleteMap.get(d.metadataType)!.add(d.member);
    components.push({
      metadataType: d.metadataType,
      member: d.member,
      filePath: '.copado/destructive-changes.json',
      action: 'DELETE',
    });
  }

  for (const line of lines) {
    const parts = line.split(/\t+/);
    const gitStatus = parts[0];
    const filePath = parts[parts.length - 1];

    let action: 'ADD' | 'MODIFY' | 'DELETE' = 'MODIFY';
    if (gitStatus.startsWith('A')) action = 'ADD';
    else if (gitStatus.startsWith('D')) action = 'DELETE';
    else if (gitStatus.startsWith('R')) action = 'MODIFY';

    const comp = mapFilePathToComponent(filePath, action);
    if (!comp) continue;

    // If a .object file was removed only because its last field was destructively deleted, don't delete the whole CustomObject
    if (
      action === 'DELETE' &&
      comp.metadataType === 'CustomObject' &&
      objectsWithFieldDeletes.has(comp.member)
    ) {
      continue;
    }

    // Expand Metadata API .object files into exact sub-components (e.g. CustomField: Lead.NumberofLocations__c)
    if (
      action !== 'DELETE' &&
      comp.metadataType === 'CustomObject' &&
      comp.filePath.endsWith('.object')
    ) {
      const subComps = await extractObjectSubComponents(repoDir, fromRef, toRef, comp.filePath, comp.member);
      if (subComps && subComps.length > 0) {
        filesToCopy.add(comp.filePath);
        for (const sc of subComps) {
          components.push(sc);
          if (!addModifyMap.has(sc.metadataType)) addModifyMap.set(sc.metadataType, new Set());
          addModifyMap.get(sc.metadataType)!.add(sc.member);
        }
        continue;
      }
    }

    components.push(comp);
    if (action === 'DELETE') {
      if (!deleteMap.has(comp.metadataType)) deleteMap.set(comp.metadataType, new Set());
      deleteMap.get(comp.metadataType)!.add(comp.member);
    } else {
      if (!addModifyMap.has(comp.metadataType)) addModifyMap.set(comp.metadataType, new Set());
      addModifyMap.get(comp.metadataType)!.add(comp.member);
      filesToCopy.add(comp.filePath);

      // Ensure companion files (e.g. .cls + .cls-meta.xml or full lwc bundle) are also copied
      if (comp.metadataType === 'ApexClass' || comp.metadataType === 'ApexTrigger' || comp.metadataType === 'ApexPage') {
        const metaCompanion = comp.filePath.endsWith('-meta.xml')
          ? comp.filePath.replace('-meta.xml', '')
          : `${comp.filePath}-meta.xml`;
        if (fs.existsSync(path.join(repoDir, metaCompanion))) {
          filesToCopy.add(metaCompanion);
        }
      } else if (comp.metadataType === 'LightningComponentBundle' || comp.metadataType === 'AuraDefinitionBundle') {
        const bundleDir = path.dirname(comp.filePath);
        const absBundle = path.join(repoDir, bundleDir);
        if (fs.existsSync(absBundle)) {
          for (const entry of fs.readdirSync(absBundle)) {
            filesToCopy.add(`${bundleDir}/${entry}`.replace(/\\/g, '/'));
          }
        }
      }
    }
  }

  const packageDir = path.join(outputDir, 'package');
  fs.mkdirSync(packageDir, { recursive: true });

  const packageXml = buildPackageXml(addModifyMap, apiVersion);
  fs.writeFileSync(path.join(packageDir, 'package.xml'), packageXml, 'utf8');

  let destructiveXml: string | null = null;
  if (deleteMap.size > 0) {
    destructiveXml = buildPackageXml(deleteMap, apiVersion);
    const destDir = path.join(outputDir, 'destructiveChanges');
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(path.join(destDir, 'destructiveChangesPost.xml'), destructiveXml, 'utf8');
  }

  // Copy changed source files preserving SFDX tree
  for (const relPath of filesToCopy) {
    const src = path.join(repoDir, relPath);
    const dst = path.join(outputDir, 'source', relPath);
    if (fs.existsSync(src) && fs.statSync(src).isFile()) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }

  // Build Metadata API deploy zip
  const zip = new AdmZip();
  zip.addFile('package.xml', Buffer.from(packageXml, 'utf8'));
  if (destructiveXml) {
    zip.addFile('destructiveChangesPost.xml', Buffer.from(destructiveXml, 'utf8'));
  }

  const sourceRoot = path.join(outputDir, 'source');
  if (fs.existsSync(sourceRoot)) {
    const defaultDir = findDefaultDir(sourceRoot);
    if (defaultDir) {
      addDirToZip(zip, defaultDir, '', addModifyMap);
    }
  }

  const zipPath = path.join(outputDir, 'delta-deploy.zip');
  zip.writeZip(zipPath);

  // Deduplicate component list for clean UI display
  const dedup = new Map<string, DeltaComponent>();
  for (const c of components) {
    dedup.set(`${c.action}:${c.metadataType}:${c.member}`, c);
  }
  const uniqueComponents = Array.from(dedup.values());

  return {
    fromRef,
    toRef,
    outputDir,
    zipPath,
    packageXml,
    destructiveXml,
    components: uniqueComponents,
    totalAddedOrModified: uniqueComponents.filter((c) => c.action !== 'DELETE').length,
    totalDeleted: uniqueComponents.filter((c) => c.action === 'DELETE').length,
  };
}

function findDefaultDir(root: string): string | null {
  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = path.join(root, entry.name);
    if (entry.name === 'default') return full;
    const nested = findDefaultDir(full);
    if (nested) return nested;
  }
  return null;
}

const KEEP_META_XML_SUFFIXES = [
  '.cls-meta.xml',
  '.trigger-meta.xml',
  '.page-meta.xml',
  '.component-meta.xml',
  '.resource-meta.xml',
  '.js-meta.xml',
];

function toMetadataApiZipPath(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/');
  if (!norm.endsWith('-meta.xml')) return norm;
  if (KEEP_META_XML_SUFFIXES.some((s) => norm.endsWith(s))) return norm;
  return norm.slice(0, -'-meta.xml'.length);
}

function addDirToZip(
  zip: AdmZip,
  dir: string,
  zipBase: string,
  addModifyMap: Map<string, Set<string>>,
): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = zipBase ? `${zipBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Assemble SFDX objects/<Obj>/... folder into Metadata API objects/<Obj>.object
      if (zipBase === 'objects') {
        const assembledXml = assembleSfdxObjectFolderToMetadataXml(abs, entry.name);
        if (assembledXml) {
          zip.addFile(`objects/${entry.name}.object`, Buffer.from(assembledXml, 'utf8'));
        }
        continue;
      }
      addDirToZip(zip, abs, rel, addModifyMap);
    } else if (zipBase === 'objects' && entry.name.endsWith('.object')) {
      // Legacy monolithic objects/<Obj>.object: filter to ONLY components present in package.xml addModifyMap
      const objName = entry.name.replace('.object', '');
      const filteredXml = filterLegacyObjectXmlByPackage(
        fs.readFileSync(abs, 'utf8'),
        objName,
        addModifyMap,
      );
      zip.addFile(rel, Buffer.from(filteredXml, 'utf8'));
    } else {
      zip.addFile(toMetadataApiZipPath(rel), fs.readFileSync(abs));
    }
  }
}

const SFDX_SUBFOLDER_TO_TAG: Record<string, { xmlTag: string; rootKey: string; ext: string }> = {
  fields: { xmlTag: 'fields', rootKey: 'CustomField', ext: '.field-meta.xml' },
  validationRules: { xmlTag: 'validationRules', rootKey: 'ValidationRule', ext: '.validationRule-meta.xml' },
  listViews: { xmlTag: 'listViews', rootKey: 'ListView', ext: '.listView-meta.xml' },
  recordTypes: { xmlTag: 'recordTypes', rootKey: 'RecordType', ext: '.recordType-meta.xml' },
  webLinks: { xmlTag: 'webLinks', rootKey: 'WebLink', ext: '.webLink-meta.xml' },
  businessProcesses: { xmlTag: 'businessProcesses', rootKey: 'BusinessProcess', ext: '.businessProcess-meta.xml' },
  compactLayouts: { xmlTag: 'compactLayouts', rootKey: 'CompactLayout', ext: '.compactLayout-meta.xml' },
  fieldSets: { xmlTag: 'fieldSets', rootKey: 'FieldSet', ext: '.fieldSet-meta.xml' },
};

function assembleSfdxObjectFolderToMetadataXml(objDir: string, objName: string): string | null {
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

  const customObj: Record<string, unknown> = {
    '@_xmlns': 'http://soap.sforce.com/2006/04/metadata',
  };
  let hasContent = false;

  const objMetaPath = path.join(objDir, `${objName}.object-meta.xml`);
  if (fs.existsSync(objMetaPath)) {
    const parsed = parser.parse(fs.readFileSync(objMetaPath, 'utf8')) as { CustomObject?: Record<string, unknown> };
    if (parsed.CustomObject) {
      Object.assign(customObj, parsed.CustomObject);
      hasContent = true;
    }
  }

  for (const [folder, spec] of Object.entries(SFDX_SUBFOLDER_TO_TAG)) {
    const subDir = path.join(objDir, folder);
    if (!fs.existsSync(subDir)) continue;
    const items: Record<string, unknown>[] = [];
    for (const file of fs.readdirSync(subDir).sort()) {
      if (!file.endsWith(spec.ext)) continue;
      const parsed = parser.parse(fs.readFileSync(path.join(subDir, file), 'utf8')) as Record<string, Record<string, unknown>>;
      const inner = parsed[spec.rootKey];
      if (!inner) continue;
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(inner)) {
        if (!k.startsWith('@_')) cleaned[k] = v;
      }
      if (!cleaned.fullName) {
        cleaned.fullName = file.slice(0, -spec.ext.length);
      }
      items.push(cleaned);
    }
    if (items.length > 0) {
      customObj[spec.xmlTag] = items;
      hasContent = true;
    }
  }

  if (!hasContent) return null;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build({ CustomObject: customObj })}`;
}

function filterLegacyObjectXmlByPackage(
  rawXml: string,
  objName: string,
  addModifyMap: Map<string, Set<string>>,
): string {
  if (addModifyMap.get('CustomObject')?.has(objName)) {
    return rawXml;
  }
  try {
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

    const parsed = parser.parse(rawXml) as { CustomObject?: Record<string, unknown> };
    const root = parsed.CustomObject || {};
    const filtered: Record<string, unknown> = {
      '@_xmlns': root['@_xmlns'] || 'http://soap.sforce.com/2006/04/metadata',
    };

    for (const [tag, mdType] of Object.entries(OBJECT_SUBTAG_TO_TYPE)) {
      const allowedMembers = addModifyMap.get(mdType);
      if (!allowedMembers || !root[tag]) continue;
      const list = (Array.isArray(root[tag]) ? root[tag] : [root[tag]]) as Record<string, unknown>[];
      const kept = list.filter((item) => item?.fullName && allowedMembers.has(`${objName}.${String(item.fullName)}`));
      if (kept.length > 0) {
        filtered[tag] = kept;
      }
    }

    return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build({ CustomObject: filtered })}`;
  } catch {
    return rawXml;
  }
}
