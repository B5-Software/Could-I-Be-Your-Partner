/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root: Record<string, unknown>) {
  'use strict';
  const MAX_ROWS = 120;
  const MAX_COLUMNS = 8;
  const MAX_CELL = 180;
  const MARKUP_LIMIT = 16 * 1024;
  const STYLE_LIMIT = 12 * 1024;
  const SCRIPT_LIMIT = 24 * 1024;
  type Cell = string | number | null;
  const text = (value: unknown, max: number): value is string =>
    typeof value === 'string' &&
    value.length <= max &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
  function validate(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object') {
      throw new Error('Invalid interactive content. Use bounded table data.');
    }
    const record = value as Record<string, unknown>;
    if (Object.hasOwn(record, 'html')) {
      if (
        Object.keys(record).some(
          (key) => !['title', 'html', 'css', 'script', 'height'].includes(key),
        ) ||
        !text(record.title, 120) ||
        !record.title.trim() ||
        !text(record.html, MARKUP_LIMIT) ||
        !record.html.trim() ||
        (record.css !== undefined && !text(record.css, STYLE_LIMIT)) ||
        (record.script !== undefined && !text(record.script, SCRIPT_LIMIT)) ||
        (record.height !== undefined &&
          (!Number.isInteger(record.height) ||
            (record.height as number) < 120 ||
            (record.height as number) > 700))
      )
        throw new Error('Invalid widget. Use bounded HTML, CSS and JavaScript.');
      return {
        title: record.title.trim(),
        html: record.html,
        css: record.css ?? '',
        script: record.script ?? '',
        height: record.height ?? 300,
      };
    }
    if (
      Object.keys(record).some(
        (key) => !['title', 'columns', 'rows', 'chartColumn'].includes(key),
      ) ||
      !text(record.title, 120) ||
      !record.title.trim() ||
      !Array.isArray(record.columns) ||
      record.columns.length < 1 ||
      record.columns.length > MAX_COLUMNS ||
      !record.columns.every((column) => text(column, 60) && column.trim()) ||
      !Array.isArray(record.rows) ||
      record.rows.length < 1 ||
      record.rows.length > MAX_ROWS ||
      record.rows.some(
        (row) =>
          !Array.isArray(row) ||
          row.length !== (record.columns as unknown[]).length ||
          row.some(
            (cell: unknown) =>
              !(
                cell === null ||
                (typeof cell === 'number' && Number.isFinite(cell)) ||
                text(cell, MAX_CELL)
              ),
          ),
      )
    )
      throw new Error('Invalid interactive content. Use bounded table data.');
    const chartColumn = record.chartColumn as number | undefined;
    if (
      chartColumn !== undefined &&
      (!Number.isInteger(chartColumn) ||
        chartColumn < 0 ||
        chartColumn >= (record.columns as unknown[]).length ||
        !(record.rows as unknown[][]).every((row) => {
          const cell = row[chartColumn];
          return cell === null || (typeof cell === 'number' && Number.isFinite(cell));
        }))
    )
      throw new Error('The chart column must contain numbers or null.');
    return {
      title: record.title.trim(),
      columns: [...(record.columns as string[])],
      rows: (record.rows as Cell[][]).map((row) => [...row]),
      ...(chartColumn !== undefined && { chartColumn }),
    };
  }
  const api = {
    validate,
    MAX_ROWS,
    MAX_COLUMNS,
    MAX_CELL,
    MARKUP_LIMIT,
    STYLE_LIMIT,
    SCRIPT_LIMIT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.InteractiveContent = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
