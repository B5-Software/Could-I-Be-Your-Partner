/* SPDX-License-Identifier: GPL-3.0-or-later */
import { hasPanelKey, panelText } from './i18n';
const QUANT_PANEL_DOMAINS = [
  'quantBaseHistory',
  'quantKrakenArchive',
  'quantValidation',
  'quantEvent',
  'quantExecution',
  'quantStrategy',
  'quantNativePaper',
  'quantSource',
  'quantWorkbench',
];
export function quantText(language: string, key: string): string {
  for (let i = QUANT_PANEL_DOMAINS.length - 1; i >= 0; i--) {
    const domain = QUANT_PANEL_DOMAINS[i]!;
    if (hasPanelKey(domain, key, language)) return panelText(domain, key, language);
  }
  return key;
}
export type QuantLabel = string;
