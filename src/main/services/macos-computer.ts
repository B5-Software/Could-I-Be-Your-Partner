/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { srcPath } = require('../../shared/repo-paths') as {
  srcPath: (...segments: string[]) => string;
};

const KEY_CODES = {
  A: 0,
  S: 1,
  D: 2,
  F: 3,
  H: 4,
  G: 5,
  Z: 6,
  X: 7,
  C: 8,
  V: 9,
  B: 11,
  Q: 12,
  W: 13,
  E: 14,
  R: 15,
  Y: 16,
  T: 17,
  1: 18,
  2: 19,
  3: 20,
  4: 21,
  6: 22,
  5: 23,
  '=': 24,
  9: 25,
  7: 26,
  '-': 27,
  8: 28,
  0: 29,
  ']': 30,
  O: 31,
  U: 32,
  '[': 33,
  I: 34,
  P: 35,
  Enter: 36,
  L: 37,
  J: 38,
  "'": 39,
  K: 40,
  ';': 41,
  '\\': 42,
  ',': 43,
  '/': 44,
  N: 45,
  M: 46,
  '.': 47,
  Tab: 48,
  Space: 49,
  '`': 50,
  Backspace: 51,
  Escape: 53,
  LeftSuper: 55,
  LeftShift: 56,
  CapsLock: 57,
  LeftAlt: 58,
  LeftControl: 59,
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
  Home: 115,
  PageUp: 116,
  Delete: 117,
  End: 119,
  PageDown: 121,
  Left: 123,
  Right: 124,
  Down: 125,
  Up: 126,
};
const MODIFIERS = new Map<number, number>([
  [55, 1 << 20],
  [56, 1 << 17],
  [58, 1 << 19],
  [59, 1 << 18],
]);

interface MacBridge {
  invoke(action: string, args: string): string;
  getUITree(): Promise<string> | string;
}

function loadMacBridge(): MacBridge {
  return require(srcPath('main', 'native', 'macos-computer', 'cibyp_computer.node')) as MacBridge;
}

function createMacComputer(bridge: MacBridge = loadMacBridge()) {
  const invoke = (action: string, args: Record<string, unknown> = {}) => {
    const result = JSON.parse(bridge.invoke(action, JSON.stringify(args)));
    if (result.ok === false) {
      const error = new Error(result.error) as Error & { code?: unknown };
      error.code = result.code;
      throw error;
    }
    return result;
  };
  const heldModifiers = new Set<number>();
  let dragging = false;
  const button = (value: number, down: boolean, count = 1) => {
    invoke('button', { button: value, down, count });
    if (value === 0) dragging = down;
  };
  const keys = (down: boolean, values: unknown[]) => {
    for (const code of values) {
      if (!Number.isInteger(code)) throw new Error('Unknown macOS key');
      if (MODIFIERS.has(code as number)) {
        if (down) heldModifiers.add(code as number);
        else heldModifiers.delete(code as number);
      }
      let flags = 0;
      for (const held of heldModifiers) flags |= MODIFIERS.get(held)!;
      invoke('key', { code, down, flags });
    }
  };
  return {
    invoke,
    getUITree: async () => {
      const result = JSON.parse(await bridge.getUITree());
      if (result.ok === false) {
        const error = new Error(result.error) as Error & { code?: unknown };
        error.code = result.code;
        throw error;
      }
      return result;
    },
    Key: KEY_CODES,
    Point: class Point {
      declare x: number;
      declare y: number;
      constructor(x: number, y: number) {
        this.x = x;
        this.y = y;
      }
    },
    Button: { LEFT: 0, RIGHT: 1, MIDDLE: 2 },
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    mouse: {
      setPosition: async (point: { x: number; y: number }) => {
        invoke('move', { ...point, drag: dragging });
      },
      getPosition: async () => invoke('cursor'),
      pressButton: async (value: number) => button(value, true),
      releaseButton: async (value: number) => {
        dragging = false;
        button(value, false);
      },
      click: async (value: number) => {
        try {
          button(value, true);
        } finally {
          button(value, false);
        }
      },
      doubleClick: async (value: number) => {
        try {
          button(value, true, 1);
        } finally {
          button(value, false, 1);
        }
        try {
          button(value, true, 2);
        } finally {
          button(value, false, 2);
        }
      },
      scrollDown: async (amount: number) => {
        invoke('scroll', { vertical: -amount, horizontal: 0 });
      },
      scrollUp: async (amount: number) => {
        invoke('scroll', { vertical: amount, horizontal: 0 });
      },
      scrollRight: async (amount: number) => {
        invoke('scroll', { vertical: 0, horizontal: -amount });
      },
      scrollLeft: async (amount: number) => {
        invoke('scroll', { vertical: 0, horizontal: amount });
      },
    },
    keyboard: {
      pressKey: async (...values: unknown[]) => keys(true, values),
      releaseKey: async (...values: unknown[]) => keys(false, values),
      type: async (value: unknown) => {
        const characters = Array.from(String(value));
        if (characters.length > 50000) throw new Error('Text exceeds 50000 characters');
        for (let offset = 0; offset < characters.length; offset += 128) {
          invoke('type', { text: characters.slice(offset, offset + 128).join('') });
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      },
    },
  };
}

export { createMacComputer, loadMacBridge, KEY_CODES };
