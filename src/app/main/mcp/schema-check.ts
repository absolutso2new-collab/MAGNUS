/**
 * A small checker for the JSON Schema subset that MCP tools use for their arguments (type, properties, required,
 * enum, const, items, length and range limits, additionalProperties). Anything it does not understand is ignored,
 * but `additionalProperties` defaults to FALSE here: an argument the schema does not name is refused.
 */
type Schema = Record<string, unknown>;

const MAX_DEPTH = 12;

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function check(value: unknown, schema: unknown, path: string, depth: number, errors: string[]): void {
  if (depth > MAX_DEPTH || errors.length >= 5) return;
  if (schema === null || typeof schema !== 'object') return;
  const s = schema as Schema;
  if ('const' in s && JSON.stringify(s['const']) !== JSON.stringify(value)) errors.push(`${path}: not the allowed value`);
  if (Array.isArray(s['enum']) && !s['enum'].some((e) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${path}: not one of the allowed values`);
  const types = s['type'] === undefined ? undefined : Array.isArray(s['type']) ? (s['type'] as string[]) : [String(s['type'])];
  if (types) {
    const t = typeOf(value);
    if (!types.some((x) => x === t || (x === 'number' && t === 'integer'))) {
      errors.push(`${path}: expected ${types.join('/')}, got ${t}`);
      return;
    }
  }
  if (typeof value === 'string') {
    if (typeof s['maxLength'] === 'number' && value.length > s['maxLength']) errors.push(`${path}: too long`);
    if (typeof s['minLength'] === 'number' && value.length < s['minLength']) errors.push(`${path}: too short`);
  }
  if (typeof value === 'number') {
    if (typeof s['maximum'] === 'number' && value > s['maximum']) errors.push(`${path}: too large`);
    if (typeof s['minimum'] === 'number' && value < s['minimum']) errors.push(`${path}: too small`);
  }
  if (Array.isArray(value)) {
    if (typeof s['maxItems'] === 'number' && value.length > s['maxItems']) errors.push(`${path}: too many items`);
    if (s['items'] !== undefined) value.forEach((v, i) => check(v, s['items'], `${path}[${i}]`, depth + 1, errors));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (s['properties'] !== null && typeof s['properties'] === 'object' ? s['properties'] : {}) as Record<string, unknown>;
    if (Array.isArray(s['required'])) for (const r of s['required']) if (typeof r === 'string' && !Object.hasOwn(obj, r)) errors.push(`${path}.${r}: missing`);
    for (const [k, v] of Object.entries(obj)) {
      if (Object.hasOwn(props, k)) check(v, props[k], `${path}.${k}`, depth + 1, errors);
      else if (s['additionalProperties'] === true) continue;
      else if (s['additionalProperties'] !== null && typeof s['additionalProperties'] === 'object') check(v, s['additionalProperties'], `${path}.${k}`, depth + 1, errors);
      else errors.push(`${path}.${k}: not allowed`);
    }
  }
}

/** Returns a list of problems (empty = the value fits). The text names the place, never the value. */
export function validateAgainstSchema(value: unknown, schema: unknown): string[] {
  const errors: string[] = [];
  check(value, schema ?? { type: 'object' }, '$', 0, errors);
  return errors;
}
