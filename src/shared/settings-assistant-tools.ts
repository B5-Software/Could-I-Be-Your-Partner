/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface JsonSchemaProperty {
  [key: string]: unknown;
}
interface AssistantTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, JsonSchemaProperty>;
      required: string[];
      additionalProperties: false;
    };
  };
}
const tool = (
  name: string,
  description: string,
  properties: Record<string, JsonSchemaProperty>,
  required: string[] = [],
): AssistantTool => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  },
});
const text: JsonSchemaProperty = { type: 'string' };
const tools: AssistantTool[] = [
  tool(
    'settings_read',
    'Search controls by label, translated name, keyword or exact path. Returns editable values and navigation-only destinations. Use nextOffset to continue.',
    {
      query: text,
      category: text,
      limit: { type: 'integer', minimum: 1, maximum: 24 },
      offset: { type: 'integer', minimum: 0 },
    },
  ),
  tool(
    'settings_patch',
    'Apply explicit user changes to exact editable paths. The batch is validated before any setting changes.',
    {
      changes: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          properties: { path: text, value: { type: ['string', 'number', 'boolean'] } },
          required: ['path', 'value'],
          additionalProperties: false,
        },
      },
    },
    ['changes'],
  ),
  tool(
    'settings_navigate',
    'Open a setting. Pass the exact target from settings_read as path. Ambiguous queries return choices. Manual controls reveal their location only.',
    {
      path: text,
    },
    ['path'],
  ),
  tool(
    'settings_reset',
    'Restore the defaults of explicitly requested editable settings. Use exact paths returned by settings_read.',
    {
      paths: { type: 'array', items: text, minItems: 1, maxItems: 20 },
    },
    ['paths'],
  ),
];
export = tools;
