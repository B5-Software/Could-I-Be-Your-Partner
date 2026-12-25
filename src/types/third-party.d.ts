/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

/**
 * Minimal ambient module declarations for third-party packages that ship without
 * TypeScript declarations. Prefer these over `@ts-ignore` or `any` casts.
 */

declare module 'imap-simple' {
  export interface ImapSimpleOptions {
    imap?: Record<string, unknown>;
    user?: string;
    password?: string;
    [key: string]: unknown;
  }
  export interface ImapSimple {
    connect(): Promise<ImapSimple>;
    openBox(name: string, options?: Record<string, unknown>): Promise<unknown>;
    search(criteria: unknown, options?: Record<string, unknown>): Promise<unknown[]>;
    end(): void;
    [key: string]: unknown;
  }
  export function connect(options: ImapSimpleOptions): Promise<ImapSimple>;
}

declare module 'sherpa-onnx-node' {
  export interface SherpaOnnxConfig {
    [key: string]: unknown;
  }
  export interface OfflineRecognizer {
    createStream(): unknown;
    decode(stream: unknown): void;
    getResult(stream: unknown): { text?: string; [key: string]: unknown };
    [key: string]: unknown;
  }
  export const OfflineRecognizer: {
    new (config: SherpaOnnxConfig): OfflineRecognizer;
  };
  export const OfflineTts: unknown;
  export const KeywordSpotter: unknown;
}

declare module 'pptxgenjs' {
  export interface AddTextOptions {
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    [key: string]: unknown;
  }
  export interface Slide {
    addText(text: string, options?: AddTextOptions): unknown;
    addNotes(notes: string): unknown;
    addImage(options: Record<string, unknown>): unknown;
    addTable(rows: unknown, options?: Record<string, unknown>): unknown;
    [key: string]: unknown;
  }
  export default class PptxGenJS {
    constructor();
    addSlide(): Slide;
    writeFile(options: { fileName: string }): Promise<string>;
    write(props: { outputType?: string; [key: string]: unknown }): Promise<unknown>;
    [key: string]: unknown;
  }
}

declare module 'docx' {
  export class Document {
    constructor(options?: Record<string, unknown>);
  }
  export class Packer {
    static toBuffer(doc: unknown): Promise<Buffer>;
    static toBlob(doc: unknown): Promise<unknown>;
  }
  export const Paragraph: unknown;
  export const TextRun: unknown;
  export const HeadingLevel: unknown;
  export const Table: unknown;
  export const TableRow: unknown;
  export const TableCell: unknown;
  export const WidthType: unknown;
  export const AlignmentType: unknown;
}

declare module 'ssh2' {
  export interface ConnectConfig {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    privateKey?: string;
    [key: string]: unknown;
  }
  export class Client {
    connect(config: ConnectConfig): this;
    exec(command: string, callback: (err: Error | undefined, stream: unknown) => void): this;
    sftp(callback: (err: Error | undefined, sftp: unknown) => void): this;
    end(): void;
    on(event: string, listener: (...args: unknown[]) => void): this;
    [key: string]: unknown;
  }
}

declare module 'qrcode' {
  export function toDataURL(text: string, options?: Record<string, unknown>): Promise<string>;
  export function toString(text: string, options?: Record<string, unknown>): Promise<string>;
}

declare module 'otpauth' {
  export class Secret {
    constructor(options?: unknown);
    static fromBase32(input: string): Secret;
    base32: string;
  }
  export class TOTP {
    constructor(options?: Record<string, unknown>);
    generate(options?: Record<string, unknown>): string;
    validate(options: Record<string, unknown>): number | null;
    toString(): string;
  }
}

declare module 'bcryptjs' {
  export function hash(data: string | Buffer, salt: number | string): Promise<string>;
  export function compare(data: string | Buffer, encrypted: string): Promise<boolean>;
}

declare module 'express-ws' {
  export default function expressWs(
    app: unknown,
    server?: unknown,
    options?: Record<string, unknown>,
  ): unknown;
}

declare module 'mammoth' {
  export function extractRawText(input: { buffer?: Buffer; path?: string }): Promise<{
    value: string;
    messages: unknown[];
  }>;
  export function convertToHtml(input: { buffer?: Buffer; path?: string }): Promise<{
    value: string;
    messages: unknown[];
  }>;
}

declare module 'mailparser' {
  export interface ParsedMail {
    subject?: string;
    text?: string;
    html?: string | false;
    from?: unknown;
    to?: unknown;
    attachments: Array<{
      filename?: string;
      content: Buffer;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  }
  export function simpleParser(source: Buffer | string): Promise<ParsedMail>;
}

declare module 'nodemailer' {
  export interface Transporter {
    sendMail(mail: Record<string, unknown>): Promise<{
      message?: Buffer | string;
      response?: string;
      [key: string]: unknown;
    }>;
    close(): void;
  }
  export function createTransport(config: Record<string, unknown> | string): Transporter;
  export function createTestAccount(): Promise<Record<string, unknown>>;
}

declare module 'playwright' {
  export class Chromium {
    static launch(options?: Record<string, unknown>): Promise<Browser>;
  }
  export interface Browser {
    newPage(options?: Record<string, unknown>): Promise<Page>;
    close(): Promise<void>;
    [key: string]: unknown;
  }
  export interface Page {
    goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
    evaluate<T = unknown>(fn: string | ((...args: unknown[]) => T)): Promise<T>;
    close(): Promise<void>;
    [key: string]: unknown;
  }
}

declare module 'pizzip' {
  export default class PizZip {
    constructor(data?: Buffer | string | Uint8Array);
    file(name: string): { asText(): string; [key: string]: unknown } | null;
    generateAsync(options: { type: string; compression?: string }): Promise<Buffer>;
    [key: string]: unknown;
  }
}

declare module 'js-yaml' {
  export function load(input: string, options?: Record<string, unknown>): unknown;
  export function dump(value: unknown, options?: Record<string, unknown>): string;
  export function loadAll(input: string): unknown[];
}

declare module 'sharp' {
  export default function sharp(input?: Buffer | string | Uint8Array): SharpInstance;
  export interface SharpInstance {
    resize(width?: number, height?: number, options?: Record<string, unknown>): SharpInstance;
    toBuffer(options?: Record<string, unknown>): Promise<Buffer>;
    toFile(path: string, options?: Record<string, unknown>): Promise<unknown>;
    metadata(): Promise<Record<string, unknown>>;
    [key: string]: unknown;
  }
}

declare module 'fast-xml-parser' {
  export class XMLParser {
    constructor(options?: Record<string, unknown>);
    parse(input: string): unknown;
  }
  export class XMLBuilder {
    constructor(options?: Record<string, unknown>);
    build(value: unknown): string;
  }
}

declare module 'htmlparser2' {
  export function parseDocument(input: string, options?: Record<string, unknown>): unknown;
  export function parseDOM(input: string, options?: Record<string, unknown>): unknown[];
}

declare module 'ethers' {
  export const JsonRpcProvider: unknown;
  export const Wallet: unknown;
  export const Contract: unknown;
  export const Interface: unknown;
  export const parseUnits: unknown;
  export const formatUnits: unknown;
  export const getAddress: unknown;
  export const isAddress: unknown;
}

declare module '@noble/curves/*' {
  export const secp256k1: unknown;
}
