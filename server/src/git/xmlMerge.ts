import { XMLParser, XMLBuilder } from 'fast-xml-parser';

const KEYED_TAG_MAP: Record<string, string> = {
  fieldPermissions: 'field',
  objectPermissions: 'object',
  classAccesses: 'apexClass',
  pageAccesses: 'apexPage',
  tabVisibilities: 'tab',
  tabSettings: 'tab',
  applicationVisibilities: 'application',
  recordTypeVisibilities: 'recordType',
  userPermissions: 'name',
  customPermissions: 'name',
  flowAccesses: 'flow',
  customMetadataTypeAccesses: 'name',
  externalDataSourceAccesses: 'externalDataSource',
  labels: 'fullName',
  valueSetDefinition: 'fullName',
};

const SUPPORTED_SUFFIXES = [
  '.profile-meta.xml',
  '.permissionset-meta.xml',
  '.labels-meta.xml',
];

export function isSemanticXmlSupported(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return SUPPORTED_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export interface SemanticMergeResult {
  resolved: boolean;
  content?: string;
  reason?: string;
}

function normalizeArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(',')}]`;
  const rec = obj as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

export function trySemanticXmlMerge(
  filePath: string,
  baseXml: string,
  oursXml: string,
  theirsXml: string,
): SemanticMergeResult {
  if (!isSemanticXmlSupported(filePath)) {
    return { resolved: false, reason: 'File type does not support semantic XML merge' };
  }

  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      parseTagValue: false,
      trimValues: true,
    });

    const baseObj = baseXml.trim() ? parser.parse(baseXml) : {};
    const oursObj = oursXml.trim() ? parser.parse(oursXml) : {};
    const theirsObj = theirsXml.trim() ? parser.parse(theirsXml) : {};

    const rootKeys = new Set([
      ...Object.keys(baseObj).filter((k) => k !== '?xml'),
      ...Object.keys(oursObj).filter((k) => k !== '?xml'),
      ...Object.keys(theirsObj).filter((k) => k !== '?xml'),
    ]);

    if (rootKeys.size !== 1) {
      return { resolved: false, reason: 'Multiple or empty XML root elements' };
    }

    const rootTag = Array.from(rootKeys)[0];
    const baseRoot = (baseObj[rootTag] ?? {}) as Record<string, unknown>;
    const oursRoot = (oursObj[rootTag] ?? {}) as Record<string, unknown>;
    const theirsRoot = (theirsObj[rootTag] ?? {}) as Record<string, unknown>;

    const allChildTags = new Set([
      ...Object.keys(baseRoot),
      ...Object.keys(oursRoot),
      ...Object.keys(theirsRoot),
    ]);

    const mergedRoot: Record<string, unknown> = {};

    for (const tag of allChildTags) {
      if (tag.startsWith('@_')) {
        mergedRoot[tag] = oursRoot[tag] ?? theirsRoot[tag] ?? baseRoot[tag];
        continue;
      }

      const keyField = KEYED_TAG_MAP[tag];
      if (!keyField) {
        // Scalar or unkeyed tag: standard 3-way check
        const bStr = stableStringify(baseRoot[tag]);
        const oStr = stableStringify(oursRoot[tag]);
        const tStr = stableStringify(theirsRoot[tag]);

        if (oStr === tStr) {
          if (oursRoot[tag] !== undefined) mergedRoot[tag] = oursRoot[tag];
        } else if (oStr === bStr) {
          if (theirsRoot[tag] !== undefined) mergedRoot[tag] = theirsRoot[tag];
        } else if (tStr === bStr) {
          if (oursRoot[tag] !== undefined) mergedRoot[tag] = oursRoot[tag];
        } else {
          return { resolved: false, reason: `Conflicting change in XML tag <${tag}>` };
        }
        continue;
      }

      // Keyed array merge
      const baseList = normalizeArray(baseRoot[tag] as Record<string, unknown> | Record<string, unknown>[]);
      const oursList = normalizeArray(oursRoot[tag] as Record<string, unknown> | Record<string, unknown>[]);
      const theirsList = normalizeArray(theirsRoot[tag] as Record<string, unknown> | Record<string, unknown>[]);

      const toMap = (items: Record<string, unknown>[]) => {
        const m = new Map<string, Record<string, unknown>>();
        for (const item of items) {
          const k = item?.[keyField];
          if (typeof k !== 'string' && typeof k !== 'number') {
            throw new Error(`Missing key <${keyField}> inside <${tag}>`);
          }
          m.set(String(k), item);
        }
        return m;
      };

      const baseMap = toMap(baseList);
      const oursMap = toMap(oursList);
      const theirsMap = toMap(theirsList);

      const allItemKeys = Array.from(
        new Set([...baseMap.keys(), ...oursMap.keys(), ...theirsMap.keys()]),
      ).sort();

      const mergedItems: Record<string, unknown>[] = [];

      for (const k of allItemKeys) {
        const b = baseMap.get(k);
        const o = oursMap.get(k);
        const t = theirsMap.get(k);
        const bStr = stableStringify(b);
        const oStr = stableStringify(o);
        const tStr = stableStringify(t);

        if (oStr === tStr) {
          if (o !== undefined) mergedItems.push(o);
        } else if (oStr === bStr) {
          if (t !== undefined) mergedItems.push(t);
        } else if (tStr === bStr) {
          if (o !== undefined) mergedItems.push(o);
        } else {
          return {
            resolved: false,
            reason: `Conflicting change in <${tag}> for ${keyField}="${k}"`,
          };
        }
      }

      if (mergedItems.length > 0) {
        mergedRoot[tag] = mergedItems;
      }
    }

    const builder = new XMLBuilder({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      format: true,
      indentBy: '    ',
      suppressEmptyNode: false,
    });

    const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const body = builder.build({ [rootTag]: mergedRoot });
    return { resolved: true, content: `${xmlDeclaration}${body}` };
  } catch (err) {
    return {
      resolved: false,
      reason: err instanceof Error ? err.message : 'XML parse failure',
    };
  }
}
