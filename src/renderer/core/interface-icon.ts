/* SPDX-License-Identifier: GPL-3.0-or-later */
import { tablerAttributes, tablerPaths } from './generated-shell-icons';

export function tablerIcon(name: string, professionalOnly = false): string {
  const path = Object.hasOwn(tablerPaths, name) ? tablerPaths[name] : tablerPaths.plus;
  return `<svg class="${professionalOnly ? 'v2-icon' : 'ui-icon'}" ${tablerAttributes} aria-hidden="true" focusable="false">${path}</svg>`;
}
