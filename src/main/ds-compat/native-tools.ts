/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Resolve outside the shim's package scope: its identical package name makes
// an internal bare import a circular self-reference rather than the native SDK.
// A static import also keeps the native runtime inside the deployed VM bundle.
const nativeTools = require('@deepseek-ai/dsh-tools');
export = nativeTools;
