// Static TypeScript AST helpers for Cloudflare config invariants
// (cloudflare.config.ts and wrangler.config.ts). Pure and offline: parses
// committed source with @babel/parser without executing config modules.

import { parse } from "@babel/parser";

const SKIP_KEYS = new Set([
  "loc",
  "start",
  "end",
  "extra",
  "comments",
  "leadingComments",
  "trailingComments",
  "innerComments",
  "tokens",
]);

function walkAst(node, visit) {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkAst(item, visit);
    }
    return;
  }
  if (typeof node.type === "string") {
    visit(node);
  }
  for (const [key, value] of Object.entries(node)) {
    if (!SKIP_KEYS.has(key) && value && typeof value === "object") {
      walkAst(value, visit);
    }
  }
}

function propertyName(prop) {
  if (prop?.type !== "ObjectProperty") {
    return null;
  }
  if (!prop.computed && prop.key?.type === "Identifier") {
    return prop.key.name;
  }
  if (prop.key?.type === "StringLiteral") {
    return prop.key.value;
  }
  return null;
}

function parseDefaultConfigCall(source, expectedCallee) {
  let ast;
  try {
    ast = parse(source, { sourceType: "module", plugins: ["typescript"] });
  } catch (error) {
    return { arg: null, error: error.message };
  }
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ExportDefaultDeclaration") {
      continue;
    }
    const decl = stmt.declaration;
    if (
      decl?.type === "CallExpression" &&
      decl.callee?.type === "Identifier" &&
      decl.callee.name === expectedCallee &&
      decl.arguments.length > 0
    ) {
      return { arg: decl.arguments[0], error: null };
    }
  }
  return {
    arg: null,
    error: `missing default export ${expectedCallee}(...)`,
  };
}

function collectExpressionObjects(expr, out) {
  if (!expr) {
    return;
  }
  if (expr.type === "ObjectExpression") {
    out.push(expr);
  } else if (expr.type === "ConditionalExpression") {
    collectExpressionObjects(expr.consequent, out);
    collectExpressionObjects(expr.alternate, out);
  } else if (expr.type === "ParenthesizedExpression") {
    collectExpressionObjects(expr.expression, out);
  } else if (
    expr.type === "TSAsExpression" ||
    expr.type === "TSSatisfiesExpression"
  ) {
    collectExpressionObjects(expr.expression, out);
  }
}

function collectConfigObjects(arg) {
  const objects = [];
  if (
    arg.type === "ArrowFunctionExpression" ||
    arg.type === "FunctionExpression"
  ) {
    if (arg.body?.type === "BlockStatement") {
      walkAst(arg.body, (node) => {
        if (node.type === "ReturnStatement") {
          collectExpressionObjects(node.argument, objects);
        }
      });
    } else {
      collectExpressionObjects(arg.body, objects);
    }
    return objects;
  }
  collectExpressionObjects(arg, objects);
  return objects;
}

function extractPortValue(node) {
  if (node?.type === "NumericLiteral") {
    return node.value;
  }
  if (node?.type === "StringLiteral") {
    return JSON.stringify(node.value);
  }
  return "<non-literal>";
}

function extractDevObject(obj) {
  let ip;
  let port;
  let hasIp = false;
  let hasPort = false;
  for (const prop of obj.properties) {
    const key = propertyName(prop);
    if (key === "ip") {
      hasIp = true;
      ip =
        prop.value?.type === "StringLiteral"
          ? prop.value.value
          : "<non-literal>";
    } else if (key === "port") {
      hasPort = true;
      port = extractPortValue(prop.value);
    }
  }
  return { ip, port, hasIp, hasPort };
}

export function parseWranglerDevBlocks(source) {
  const { arg, error } = parseDefaultConfigCall(source, "defineWranglerConfig");
  if (error) {
    return { blocks: null, error };
  }
  const blocks = [];
  for (const configObj of collectConfigObjects(arg)) {
    for (const prop of configObj.properties) {
      if (propertyName(prop) !== "dev") {
        continue;
      }
      if (prop.value?.type === "ObjectExpression") {
        blocks.push(extractDevObject(prop.value));
      } else {
        blocks.push({ invalid: true });
      }
    }
  }
  return { blocks, error: null };
}

function extractWorkerEntrypoint(workerObj) {
  for (const prop of workerObj.properties) {
    if (propertyName(prop) === "entrypoint") {
      return prop.value?.type === "StringLiteral"
        ? prop.value.value
        : "<non-literal>";
    }
  }
  return;
}

export function parseCloudflareEntrypoints(source) {
  const { arg, error } = parseDefaultConfigCall(source, "defineConfig");
  if (error) {
    return { entrypoints: null, error };
  }
  const entrypoints = [];
  for (const configObj of collectConfigObjects(arg)) {
    for (const prop of configObj.properties) {
      if (
        propertyName(prop) === "worker" &&
        prop.value?.type === "ObjectExpression"
      ) {
        entrypoints.push(extractWorkerEntrypoint(prop.value));
      }
    }
  }
  return { entrypoints, error: null };
}
