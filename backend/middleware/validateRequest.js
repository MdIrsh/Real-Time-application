import mongoose from "mongoose";

export const isValidObjectId = (val) =>
  typeof val === "string" && mongoose.Types.ObjectId.isValid(val);

const validateField = (value, rule, path, errors) => {
  if (value === undefined) {
    if (rule.required) {
      errors.push(`${path} is required`);
    }
    return undefined;
  }

  if (value === null) {
    if (rule.nullable) return null;
    if (rule.required) errors.push(`${path} cannot be null`);
    else if (rule.default !== undefined) return rule.default;
    else errors.push(`${path} cannot be null`);
    return undefined;
  }

  if (rule.type === "objectId") {
    if (typeof value !== "string" || !mongoose.Types.ObjectId.isValid(value.trim())) {
      errors.push(`${path} must be a valid ObjectId`);
      return undefined;
    }
    return value.trim();
  }

  if (rule.type === "string") {
    if (typeof value !== "string") {
      errors.push(`${path} must be a string`);
      return undefined;
    }
    const out = rule.trim ? value.trim() : value;
    if (rule.minLen !== undefined && out.length < rule.minLen) {
      errors.push(`${path} must be at least ${rule.minLen} characters`);
    }
    if (rule.maxLen !== undefined && out.length > rule.maxLen) {
      errors.push(`${path} exceeds maximum length (${rule.maxLen})`);
    }
    if (rule.pattern && out && !rule.pattern.test(out)) {
      errors.push(`${path} format is invalid`);
    }
    if (rule.enum && !rule.enum.includes(out)) {
      errors.push(`${path} must be one of: ${rule.enum.join(", ")}`);
    }
    if (rule.refine && !rule.refine(out)) {
      errors.push(rule.refineMessage || `${path} is invalid`);
    }
    return out;
  }

  if (rule.type === "number") {
    const num = rule.coerce ? Number(value) : value;
    if (typeof num !== "number" || Number.isNaN(num) || !Number.isFinite(num)) {
      errors.push(`${path} must be a valid number`);
      return undefined;
    }
    if (rule.int && !Number.isInteger(num)) {
      errors.push(`${path} must be an integer`);
    }
    if (rule.min !== undefined && num < rule.min) {
      errors.push(`${path} must be >= ${rule.min}`);
    }
    if (rule.max !== undefined && num > rule.max) {
      errors.push(`${path} must be <= ${rule.max}`);
    }
    return num;
  }

  if (rule.type === "boolean") {
    if (rule.coerce && (value === "true" || value === "false")) {
      return value === "true";
    }
    if (typeof value !== "boolean") {
      errors.push(`${path} must be a boolean`);
      return undefined;
    }
    return value;
  }

  if (rule.type === "array") {
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array`);
      return undefined;
    }
    if (rule.minItems !== undefined && value.length < rule.minItems) {
      errors.push(`${path} must contain at least ${rule.minItems} item(s)`);
    }
    if (rule.maxItems !== undefined && value.length > rule.maxItems) {
      errors.push(`${path} must contain at most ${rule.maxItems} item(s)`);
    }
    if (!rule.of) return value;
    return value.map((item, idx) => validateField(item, rule.of, `${path}[${idx}]`, errors));
  }

  if (rule.type === "object") {
    if (typeof value !== "object" || Array.isArray(value)) {
      errors.push(`${path} must be an object`);
      return undefined;
    }
    const shape = rule.shape || {};
    const allowUnknown = Boolean(rule.allowUnknown);
    const cleaned = {};
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(shape, key)) {
        if (!allowUnknown) {
          errors.push(`Unexpected field: ${path}.${key}`);
        }
        continue;
      }
    }
    for (const [key, fieldRule] of Object.entries(shape)) {
      const parsed = validateField(value[key], fieldRule, `${path}.${key}`, errors);
      if (parsed !== undefined) {
        cleaned[key] = parsed;
      }
    }
    return cleaned;
  }

  return value;
};

const validateObjectShape = (raw, schema, sectionName, errors) => {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const shape = schema.shape || {};
  const allowUnknown = Boolean(schema.allowUnknown);
  const cleaned = {};

  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(shape, key)) {
      if (!allowUnknown) {
        errors.push(`Unexpected field in ${sectionName}: ${key}`);
      }
    }
  }

  for (const [key, fieldRule] of Object.entries(shape)) {
    const parsed = validateField(input[key], fieldRule, `${sectionName}.${key}`, errors);
    if (parsed !== undefined) {
      cleaned[key] = parsed;
    }
  }

  return cleaned;
};

/**
 * Strict schema validation middleware (rejects unexpected fields, malformed IDs,
 * oversized payloads, and invalid enums cleanly with HTTP 400).
 */
export const validateRequest = ({ body, params, query } = {}) => {
  return (req, res, next) => {
    const errors = [];

    if (params) {
      const cleanedParams = validateObjectShape(req.params, params, "params", errors);
      if (errors.length === 0) {
        req.params = cleanedParams;
      }
    }

    if (query) {
      const cleanedQuery = validateObjectShape(req.query, query, "query", errors);
      if (errors.length === 0) {
        req.validatedQuery = cleanedQuery;
      }
    }

    if (body) {
      if (req.body !== undefined && (typeof req.body !== "object" || Array.isArray(req.body))) {
        errors.push("Request body must be a JSON object");
      } else {
        const cleanedBody = validateObjectShape(req.body || {}, body, "body", errors);
        if (errors.length === 0) {
          req.body = cleanedBody;
        }
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: errors[0],
        errors,
        success: false,
      });
    }

    return next();
  };
};

// Reusable domain validators & limits
export const SAFE_MEDIA_URL_OR_DATA_URI = (val, { allowEmpty = true } = {}) => {
  if (!val) return allowEmpty;
  if (val.startsWith("https://") || val.startsWith("http://")) return true;
  if (
    /^data:(image|audio|video|application\/pdf|application\/octet-stream|text\/plain|application\/msword|application\/vnd\.|application\/zip)/i.test(
      val
    )
  ) {
    // Disallow executable / HTML / SVG script payloads disguised in data URIs
    if (/^data:(image\/svg\+xml|text\/html|application\/javascript|text\/javascript)/i.test(val)) {
      return false;
    }
    return true;
  }
  return false;
};

export const escapeRegex = (str = "") =>
  String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
