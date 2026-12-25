/* SPDX-License-Identifier: GPL-3.0-or-later
 * Latest upstream schema/presentation APIs with a legacy CIBYP overload.
 * Vendored MIT-licensed modules and provenance: upstream/SOURCE.md.
 */
'use strict';
const upstream = require('./upstream/schema.mjs');
const jsonSchema = require('./upstream/json-schema.mjs');
const tsTypes = require('./upstream/ts-types.mjs');
const pyTypes = require('./upstream/py-types.mjs');
const { HarnessError } = require('@deepseek-ai/dsh-llm');
const RUN_CODE_NAME = 'run_code';

interface SchemaNode {
  type?: unknown;
  required?: unknown;
  properties?: unknown;
  items?: unknown;
  oneOf?: unknown;
  additionalProperties?: unknown;
  [key: string]: unknown;
}
interface ToolInput {
  name?: unknown;
  execute?: unknown;
  description?: unknown;
  parameters?: {
    type?: unknown;
    properties?: Record<string, unknown>;
    required?: readonly string[];
    [key: string]: unknown;
  };
  output?: {
    render?: unknown;
    schema?: unknown;
    presentationMeta?: unknown;
    [key: string]: unknown;
  } | null;
  presentationMeta?: unknown;
  [key: string]: unknown;
}

function legacyNode(node: unknown): SchemaNode {
  if (!node || typeof node !== 'object') return { type: 'string' };
  const nodeRecord = node as SchemaNode;
  const result: SchemaNode = { ...nodeRecord };
  if (typeof result.required === 'boolean') delete result.required;
  if (nodeRecord.properties) {
    const properties = nodeRecord.properties as Record<string, unknown>;
    result.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]): [string, SchemaNode] => [
        key,
        legacyNode(value),
      ]),
    );
    result.required = [
      ...new Set([
        ...(Array.isArray(nodeRecord.required) ? nodeRecord.required : []),
        ...Object.entries(properties)
          .filter(([, value]) => (value as SchemaNode).required === true)
          .map(([key]) => key),
      ]),
    ];
  }
  if (nodeRecord.items) result.items = legacyNode(nodeRecord.items);
  if (nodeRecord.oneOf) result.oneOf = (nodeRecord.oneOf as unknown[]).map(legacyNode);
  return result;
}

function parameterToJsonSchema(spec: unknown = {}): unknown {
  const specRecord = spec as SchemaNode;
  return specRecord.type || specRecord.oneOf
    ? legacyNode(specRecord)
    : upstream.parameterSchemaSpecToJsonSchema(
        Object.fromEntries(
          Object.entries(specRecord).map(([key, field]): [string, unknown] => [
            key,
            compatibleSchema(field),
          ]),
        ),
      );
}

// Older DSLs implicitly closed objects. Newer Harness releases require the
// property explicitly; preserve the old behavior without changing user data.
function compatibleSchema(spec: unknown): unknown {
  if (!spec || typeof spec !== 'object') return spec;
  const node: SchemaNode = { ...(spec as SchemaNode) };
  if (node.type === 'object' && node.additionalProperties === undefined)
    node.additionalProperties = false;
  if (node.properties)
    node.properties = Object.fromEntries(
      Object.entries(node.properties as Record<string, unknown>).map(
        ([key, field]): [string, unknown] => [key, compatibleSchema(field)],
      ),
    );
  if (node.items) node.items = compatibleSchema(node.items);
  if (node.oneOf) node.oneOf = (node.oneOf as unknown[]).map(compatibleSchema);
  return node;
}

function valueToJsonSchema(spec: unknown): unknown {
  return upstream.valueSchemaSpecToJsonSchema(compatibleSchema(spec));
}

function defineTool(definition: unknown): unknown {
  const toolDef = definition as ToolInput | null | undefined;
  if (toolDef?.name === RUN_CODE_NAME) throw new Error('run_code is reserved');
  if (!toolDef || typeof toolDef.name !== 'string' || typeof toolDef.execute !== 'function')
    throw new TypeError('defineTool requires name and execute');
  if (toolDef.output && typeof toolDef.output.render === 'function') {
    const params = toolDef.parameters;
    const parameters =
      params?.type === 'object'
        ? Object.fromEntries(
            Object.entries(params.properties || {}).map(
              ([key, field]): [string, Record<string, unknown>] => [
                key,
                {
                  ...(field as Record<string, unknown>),
                  required:
                    (field as SchemaNode).required === true || params.required?.includes(key),
                },
              ],
            ),
          )
        : params || {};
    const normalized = Object.fromEntries(
      Object.entries(parameters as Record<string, unknown>).map(
        ([key, field]): [string, unknown] => [key, compatibleSchema(field)],
      ),
    );
    const tool = upstream.defineTool({
      ...toolDef,
      parameters: normalized,
      output: { ...toolDef.output, schema: compatibleSchema(toolDef.output.schema) },
    });
    tool._rawParameters = toolDef.parameters || {};
    tool.presentationMeta = tool.output.presentationMeta || toolDef.presentationMeta || null;
    return tool;
  }
  // Pre-0.1 definitions did not require the canonical output contract.
  return {
    ...toolDef,
    description: toolDef.description || toolDef.name,
    parameters: parameterToJsonSchema(toolDef.parameters),
    _rawParameters: toolDef.parameters || {},
  };
}

function validateArgs(spec: unknown, args: unknown): unknown {
  if (typeof (spec as { execute?: unknown } | null | undefined)?.execute !== 'function')
    return upstream.validateArgs(
      Object.fromEntries(
        Object.entries((spec || {}) as Record<string, unknown>).map(
          ([key, field]): [string, unknown] => [key, compatibleSchema(field)],
        ),
      ),
      args,
    );
  const violations = jsonSchema.validateJsonSchemaValue(
    (spec as { parameters?: unknown }).parameters,
    args,
    '',
  );
  if (violations.length) throw new upstream.ToolArgsError(violations);
  return args;
}

class CodeRunFailedError extends HarnessError {
  declare info?: unknown;
  constructor(message?: string, info?: unknown) {
    super(message || 'code run failed', 'CODE_RUN_FAILED');
    this.name = 'CodeRunFailedError';
    if (info) this.info = info;
  }
}

export = {
  ...require('../../native-tools'),
  defineTool,
  validateArgs,
  parameterToJsonSchema,
  parameterSchemaSpecToJsonSchema: parameterToJsonSchema,
  valueSchemaSpecToJsonSchema: valueToJsonSchema,
  ToolArgsError: upstream.ToolArgsError,
  JsonSchemaError: jsonSchema.JsonSchemaError,
  assertSupportedJsonSchema: jsonSchema.assertSupportedJsonSchema,
  assertObjectJsonSchema: jsonSchema.assertObjectJsonSchema,
  validateJsonSchemaValue: jsonSchema.validateJsonSchemaValue,
  jsonSchemaToTs: tsTypes.jsonSchemaToTs,
  renderToolsSdk: tsTypes.renderToolsSdk,
  jsonSchemaToPy: pyTypes.jsonSchemaToPy,
  renderToolsSdkPy: pyTypes.renderToolsSdkPy,
  defineContentToolFixture: require('./upstream/testing.mjs').defineContentToolFixture,
  CodeRunFailedError,
  RUN_CODE_NAME,
};
