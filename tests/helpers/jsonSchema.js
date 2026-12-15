// A small JSON Schema (2020-12 subset) validator for the public API contract
// test: exactly the keywords docs/integrations/openapi.yaml uses — $ref (local),
// allOf, type (incl. type arrays), required, properties, items, enum, const,
// format (uuid, date, date-time, uri, email), minimum, maximum, minLength,
// maxLength, minItems, maxItems, pattern. Strict on purpose: an object property the
// schema does not declare is an error, so a response cannot grow a field the
// contract does not name. An unknown keyword throws, so the subset cannot
// silently stop covering the YAML.

const KNOWN = new Set([
  "$ref",
  "allOf",
  "type",
  "required",
  "properties",
  "items",
  "enum",
  "const",
  "format",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "description",
  "examples",
  "default",
]);

const FORMATS = {
  uuid: (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s),
  date: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)),
  "date-time": (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s),
  uri: (s) => /^https?:\/\/\S+$/.test(s),
  email: (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s),
};

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
}

const typeOk = (want, got) => want === got || (want === "number" && got === "integer");

export function makeValidator(doc) {
  const resolve = (s) => {
    if (!s.$ref) return s;
    const node = s.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce((o, k) => o?.[k], doc);
    if (!node) throw new Error(`unresolvable $ref ${s.$ref}`);
    return resolve(node);
  };

  const declared = (s) => {
    const r = resolve(s);
    const own = Object.keys(r.properties || {});
    return [...own, ...(r.allOf || []).flatMap(declared)];
  };

  function check(schema, value, path, errors, strict = true) {
    const s = resolve(schema);
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`validator does not support "${k}" at ${path}`);
    for (const sub of s.allOf || []) check(sub, value, path, errors, false);
    const got = typeOf(value);
    if (s.type) {
      const types = [].concat(s.type);
      if (!types.some((t) => typeOk(t, got))) return errors.push(`${path}: ${got} is not ${types.join("|")}`);
    }
    if ("const" in s && value !== s.const) errors.push(`${path}: ${JSON.stringify(value)} ≠ const ${s.const}`);
    if (s.enum && !s.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} not in enum`);
    if (got === "string") checkString(s, value, path, errors);
    if (got === "integer" || got === "number") checkNumber(s, value, path, errors);
    if (got === "array") checkArray(s, value, path, errors);
    if (got === "object") checkObject(s, schema, value, path, errors, strict);
    return errors;
  }

  function checkString(s, v, path, errors) {
    if (s.format && FORMATS[s.format] && !FORMATS[s.format](v)) errors.push(`${path}: "${v}" is not a ${s.format}`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) errors.push(`${path}: "${v}" does not match ${s.pattern}`);
    if (s.minLength != null && v.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
    if (s.maxLength != null && v.length > s.maxLength) errors.push(`${path}: longer than ${s.maxLength}`);
  }

  function checkNumber(s, v, path, errors) {
    if (s.minimum != null && v < s.minimum) errors.push(`${path}: ${v} < ${s.minimum}`);
    if (s.maximum != null && v > s.maximum) errors.push(`${path}: ${v} > ${s.maximum}`);
  }

  function checkArray(s, v, path, errors) {
    if (s.minItems != null && v.length < s.minItems) errors.push(`${path}: fewer than ${s.minItems} items`);
    if (s.maxItems != null && v.length > s.maxItems) errors.push(`${path}: more than ${s.maxItems} items`);
    if (s.items) v.forEach((item, i) => check(s.items, item, `${path}[${i}]`, errors));
  }

  function checkObject(s, schema, v, path, errors, strict) {
    for (const k of s.required || []) if (!(k in v)) errors.push(`${path}: missing required "${k}"`);
    for (const [k, sub] of Object.entries(s.properties || {})) if (k in v) check(sub, v[k], `${path}.${k}`, errors);
    const names = declared(schema);
    if (strict && names.length) {
      for (const k of Object.keys(v)) if (!names.includes(k)) errors.push(`${path}: undeclared property "${k}"`);
    }
  }

  /** Errors (strings) of `value` against `schema`; [] when valid. */
  return (schema, value, path = "$") => check(schema, value, path, []);
}
