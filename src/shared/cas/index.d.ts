/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

export type CasAstNode = Record<string, unknown>;
export function features(fn:(x:number)=>number,lo:number,hi:number,samples?:number): {x:number;y:number;kind:string}[];
export function sample3d(obj:object,viewport:object,variables:Record<string,number>):[number,number,number][][];

export function parse(input: string): CasAstNode;
export function simplify(node: CasAstNode): CasAstNode;
export function expand(node: CasAstNode): CasAstNode;
export function factor(node: CasAstNode): CasAstNode;
export function diff(node: CasAstNode, variable?: string, order?: number): CasAstNode;
export function integrate(node: CasAstNode, variable?: string): CasAstNode;
export function evaluateReal(
  node: CasAstNode,
  scope?: Record<string, number | CasAstNode>,
): number;
export function toAscii(node: CasAstNode): string;
export function toLatex(node: CasAstNode): string;

export class CasSession {
  constructor(initial?: Record<string, unknown>);
  eval(input: string, options?: Record<string, unknown>): Record<string, unknown>;
  addPlot(spec: Record<string, unknown>): Record<string, unknown>;
  setSlider(slider: Record<string, unknown>): Record<string, unknown>;
  getState(): Record<string, unknown>;
  toJSON(): Record<string, unknown>;
  fromJSON(data: Record<string, unknown>): void;
}
