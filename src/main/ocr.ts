/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * OCR 引擎层：
 *   - 主力 PaddleOCR（@repeato/ocr，PP-OCRv4 ONNX），返回带坐标的文本行
 *   - 兜底 Tesseract（tesseract.js），返回文本与行/词级 bbox
 *   - traineddata 定位覆盖开发/打包（asar.unpacked）/userData 缓存，绝不写到 cwd
 */

'use strict';

import * as path from 'node:path';
import * as fs from 'node:fs';

interface ElectronApp {
  getAppPath(): string;
  getPath(name: string): string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface BboxLike {
  x0?: unknown;
  y0?: unknown;
  x1?: unknown;
  y1?: unknown;
  left?: unknown;
  top?: unknown;
  width?: unknown;
  height?: unknown;
  [key: string]: unknown;
}

interface OcrWord {
  text: string;
  confidence: number;
  bbox: Rect | null;
}

interface OcrLine {
  id: number;
  text: string;
  confidence: number;
  bbox: Rect | null;
  words: OcrWord[];
}

interface RecognizedImage {
  engine: string;
  text: string;
  lines: OcrLine[];
  width: number;
  height: number;
  resized: boolean;
}

interface TraineddataResult {
  dir: string;
  gzip: boolean;
  missing: string[];
}

interface TessWord {
  text?: unknown;
  confidence?: unknown;
  bbox?: unknown;
  [key: string]: unknown;
}

interface TessLine {
  text?: unknown;
  confidence?: unknown;
  bbox?: unknown;
  words?: TessWord[] | null;
  [key: string]: unknown;
}

interface TessParagraph {
  lines?: TessLine[] | null;
  [key: string]: unknown;
}

interface TessBlock {
  paragraphs?: TessParagraph[] | null;
  [key: string]: unknown;
}

interface TesseractData {
  text?: unknown;
  blocks?: TessBlock[] | null;
}

interface TesseractWorkerOptions {
  langPath: string;
  cachePath: string;
  cacheMethod: string;
  gzip: boolean;
}

interface TessWorker {
  recognize(
    imagePath: string,
    options?: unknown,
    output?: unknown,
  ): Promise<{ data: TesseractData }>;
  terminate(): Promise<unknown>;
}

interface TesseractModule {
  createWorker(
    languages: string,
    oem: number,
    options: TesseractWorkerOptions,
  ): Promise<TessWorker>;
  OEM: { LSTM_ONLY: number };
}

interface PaddleModels {
  detectionPath: string;
  recognitionPath: string;
  dictionaryPath: string;
}

interface PaddleDetectLine {
  text?: unknown;
  mean?: unknown;
  box?: unknown;
  [key: string]: unknown;
}

interface PaddleDetectResult {
  texts?: PaddleDetectLine[] | null;
  resizedImageWidth?: unknown;
  resizedImageHeight?: unknown;
}

interface PaddleEngine {
  detect(imagePath: string): Promise<PaddleDetectResult>;
  release?: () => unknown;
}

interface PaddleModule {
  create(options?: { models: PaddleModels }): Promise<PaddleEngine>;
}

const { app } = require('electron') as { app: ElectronApp };

const languages = 'chi_sim+eng';
const PADDLE_MODEL_FILES = {
  detectionPath: 'ch_PP-OCRv4_det_infer.onnx',
  recognitionPath: 'ch_PP-OCRv4_rec_infer.onnx',
  dictionaryPath: 'ppocr_keys_v1.txt',
};

let tessWorker: TessWorker | null = null;
let tessWorkerKey = '';
let tessQueue: Promise<unknown> = Promise.resolve();
let paddleEnginePromise: Promise<PaddleEngine> | null = null;

function isFileOfSize(p: string, minBytes?: number): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).size > (minBytes || 0);
  } catch {
    return false;
  }
}

function searchRoots(): string[] {
  const roots: string[] = [];
  const push = (p: string | null | undefined): void => {
    try {
      if (p && !roots.includes(p)) roots.push(p);
    } catch {
      /* ignore */
    }
  };
  try {
    const proc = process as NodeJS.Process & { resourcesPath?: string };
    const resourcesPath = proc.resourcesPath;
    if (resourcesPath) {
      push(path.join(resourcesPath, 'app.asar.unpacked'));
      push(resourcesPath);
    }
  } catch {
    /* ignore */
  }
  try {
    push(app.getAppPath());
  } catch {
    /* ignore */
  }
  try {
    push(path.join(app.getAppPath(), '..'));
  } catch {
    /* ignore */
  }
  try {
    push(process.cwd());
  } catch {
    /* ignore */
  }
  return roots;
}

function findFirstExisting(relativePath: string): string {
  for (const root of searchRoots()) {
    const candidate = path.join(root, relativePath);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function bundledTessdataDirs(): string[] {
  const dirs: string[] = [];
  try {
    const managed = path.join(app.getPath('userData'), 'components', 'ocr', 'tessdata');
    if (fs.existsSync(managed)) dirs.push(managed);
  } catch {
    /* ignore */
  }
  for (const root of searchRoots()) {
    dirs.push(path.join(root, 'assets', 'ocr'));
  }
  return dirs.filter((d) => {
    try {
      return fs.existsSync(d);
    } catch {
      return false;
    }
  });
}

function userDataOcrDir(): string {
  const dir = path.join(app.getPath('userData'), 'ocr-data');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

/**
 * 确保 userData/ocr-data 下有可用 traineddata：
 * 优先直接使用；缺失时从 assets/ocr（开发目录 / asar.unpacked / resources）复制。
 * 返回 { dir, gzip, missing }，绝不抛异常。
 */
function ensureTraineddata(): TraineddataResult {
  const dir = userDataOcrDir();
  let gzip = false;
  const missing: string[] = [];
  const bundled = bundledTessdataDirs();
  for (const lang of ['chi_sim', 'eng']) {
    const plain = path.join(dir, `${lang}.traineddata`);
    const gz = path.join(dir, `${lang}.traineddata.gz`);
    if (isFileOfSize(plain, 1024 * 1024)) continue;
    if (isFileOfSize(gz, 512 * 1024)) {
      gzip = true;
      continue;
    }
    let copied = false;
    for (const sourceDir of bundled) {
      for (const name of [`${lang}.traineddata`, `${lang}.traineddata.gz`]) {
        const src = path.join(sourceDir, name);
        const minSize = name.endsWith('.gz') ? 512 * 1024 : 1024 * 1024;
        if (!isFileOfSize(src, minSize)) continue;
        try {
          fs.copyFileSync(src, path.join(dir, name));
          if (name.endsWith('.gz')) gzip = true;
          copied = true;
          break;
        } catch {
          /* try next source */
        }
      }
      if (copied) break;
    }
    if (!copied) missing.push(lang);
  }
  return { dir, gzip, missing };
}

async function getTessWorker(): Promise<TessWorker> {
  const { dir, gzip, missing } = ensureTraineddata();
  if (missing.length) {
    throw new Error(
      `离线 OCR 模型尚未下载（缺失 ${missing.join(', ')}），请在「设置 → 资源下载」使用中国高速镜像一键下载`,
    );
  }
  const key = `${dir}|${gzip}`;
  if (tessWorker && tessWorkerKey === key) return tessWorker;
  if (tessWorker) {
    try {
      await tessWorker.terminate();
    } catch {
      /* ignore */
    }
    tessWorker = null;
    tessWorkerKey = '';
  }
  const { createWorker, OEM } = require('tesseract.js') as TesseractModule;
  // cachePath 优先命中（worker 先读 cachePath/lang.traineddata），langPath 作为回退；
  // 两者均为普通路径（非 file:// URL），确保 tesseract 走 adapter.readCache（fs.readFile）而非 fetch。
  const workerOptions = {
    langPath: dir,
    cachePath: dir,
    cacheMethod: 'write',
    gzip: false,
  };
  if (gzip) workerOptions.gzip = true;
  tessWorker = await createWorker(languages, OEM.LSTM_ONLY, workerOptions);
  tessWorkerKey = key;
  return tessWorker;
}

function withTessLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = tessQueue.then(fn, fn);
  tessQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

function bboxToRect(bbox: unknown): Rect | null {
  if (!bbox) return null;
  const b = bbox as BboxLike;
  const x0 = Number(b.x0 ?? b.left ?? 0);
  const y0 = Number(b.y0 ?? b.top ?? 0);
  const x1 = Number(b.x1 ?? ((b.left ?? 0) as number) + ((b.width ?? 0) as number));
  const y1 = Number(b.y1 ?? ((b.top ?? 0) as number) + ((b.height ?? 0) as number));
  return {
    x: Math.round(x0),
    y: Math.round(y0),
    w: Math.max(0, Math.round(x1 - x0)),
    h: Math.max(0, Math.round(y1 - y0)),
  };
}

function polygonToRect(box: unknown): Rect | null {
  if (!Array.isArray(box) || box.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const point of box as unknown[]) {
    const p = point as [unknown, unknown] | null | undefined;
    const x = Number(p?.[0]);
    const y = Number(p?.[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    w: Math.max(0, Math.round(maxX - minX)),
    h: Math.max(0, Math.round(maxY - minY)),
  };
}

const OCR_TIMEOUT_MS = 30_000;

async function resetTessWorker(): Promise<void> {
  const current = tessWorker;
  tessWorker = null;
  tessWorkerKey = '';
  if (current) {
    try {
      await current.terminate();
    } catch {
      /* ignore */
    }
  }
}

async function recognizeWithTesseractDetailed(imagePath: string): Promise<RecognizedImage> {
  const ext = path.extname(String(imagePath || '')).toLowerCase();
  if (ext === '.svg') {
    throw new Error('Unsupported vector format for OCR: .svg');
  }
  return withTessLock(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const worker = await getTessWorker();
      const recognizePromise = worker.recognize(imagePath, undefined, { text: true, blocks: true });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`OCR timeout after ${OCR_TIMEOUT_MS}ms`)),
          OCR_TIMEOUT_MS,
        );
      });
      const { data } = await Promise.race([recognizePromise, timeoutPromise]);
      const lines: OcrLine[] = [];
      let id = 0;
      for (const block of data.blocks || []) {
        for (const paragraph of block.paragraphs || []) {
          for (const line of paragraph.lines || []) {
            lines.push({
              id: id++,
              text: String(line.text || '').trim(),
              confidence: Number(line.confidence || 0) / 100,
              bbox: bboxToRect(line.bbox),
              words: (line.words || []).map((word) => ({
                text: String(word.text || '').trim(),
                confidence: Number(word.confidence || 0) / 100,
                bbox: bboxToRect(word.bbox),
              })),
            });
          }
        }
      }
      return {
        engine: 'tesseract',
        text: String(data.text || ''),
        lines,
        width: 0,
        height: 0,
        resized: false,
      };
    } catch (err) {
      await resetTessWorker();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  });
}

function isPaddleAvailable(): boolean {
  try {
    require.resolve('@repeato/ocr');
    return true;
  } catch {
    return false;
  }
}

function resolvePaddleModels(): PaddleModels | null {
  const candidates: string[] = [];
  try {
    const managed = path.join(app.getPath('userData'), 'components', 'ocr', 'paddle');
    if (fs.existsSync(managed)) candidates.push(managed);
  } catch {
    /* ignore */
  }
  const dir = findFirstExisting(path.join('assets', 'ocr-paddle'));
  if (dir) candidates.push(dir);
  try {
    candidates.push(
      path.join(
        path.dirname(require.resolve('@repeato/ocr/package.json')),
        'build',
        'node',
        'assets',
      ),
    );
  } catch {
    /* ignore */
  }
  for (const candidate of candidates) {
    const models: PaddleModels = {
      detectionPath: path.join(candidate, PADDLE_MODEL_FILES.detectionPath),
      recognitionPath: path.join(candidate, PADDLE_MODEL_FILES.recognitionPath),
      dictionaryPath: path.join(candidate, PADDLE_MODEL_FILES.dictionaryPath),
    };
    if (
      isFileOfSize(models.detectionPath, 1024 * 1024) &&
      isFileOfSize(models.recognitionPath, 1024 * 1024) &&
      fs.existsSync(models.dictionaryPath)
    ) {
      return models;
    }
  }
  return null;
}

async function getPaddleEngine(): Promise<PaddleEngine> {
  if (!paddleEnginePromise) {
    const promise = (async () => {
      const Ocr = require('@repeato/ocr') as PaddleModule;
      const models = resolvePaddleModels();
      return models ? await Ocr.create({ models }) : await Ocr.create();
    })().catch((e) => {
      paddleEnginePromise = null;
      throw e;
    });
    paddleEnginePromise = promise;
  }
  return paddleEnginePromise as Promise<PaddleEngine>;
}

async function recognizeWithPaddleDetailed(imagePath: string): Promise<RecognizedImage> {
  const engine = await getPaddleEngine();
  const result = await engine.detect(imagePath);
  const lines: OcrLine[] = (result.texts || []).map((line, index) => ({
    id: index,
    text: String(line.text || '').trim(),
    confidence: Number.isFinite(Number(line.mean)) ? Number(line.mean) : 0,
    bbox: polygonToRect(line.box),
    words: [],
  }));
  return {
    engine: 'paddleocr',
    text: lines
      .map((l) => l.text)
      .filter(Boolean)
      .join('\n'),
    lines,
    width: Number(result.resizedImageWidth) || 0,
    height: Number(result.resizedImageHeight) || 0,
    resized: true,
  };
}

async function recognizeImageDetailed(
  imagePath: string,
  options: { engine?: string } = {},
): Promise<RecognizedImage> {
  const preferred = options.engine || 'auto';
  if (preferred !== 'tesseract' && isPaddleAvailable()) {
    try {
      return await recognizeWithPaddleDetailed(imagePath);
    } catch (e) {
      try {
        console.warn(
          '[ocr] paddleocr failed, falling back to tesseract:',
          e && (e as { message?: unknown }).message,
        );
      } catch {
        /* ignore */
      }
    }
  }
  return recognizeWithTesseractDetailed(imagePath);
}

async function recognizeImageWithTesseract(imagePath: string): Promise<string> {
  const result = await recognizeImageDetailed(imagePath, { engine: 'tesseract' });
  return result.text;
}

async function disposeOcrEngines(): Promise<void> {
  try {
    if (tessWorker) {
      await tessWorker.terminate();
    }
  } catch {
    /* ignore */
  }
  tessWorker = null;
  tessWorkerKey = '';
  try {
    const engine = await paddleEnginePromise;
    if (engine && typeof engine.release === 'function') await engine.release();
  } catch {
    /* ignore */
  }
  paddleEnginePromise = null;
}

async function resetOcrEngineCaches(): Promise<void> {
  await disposeOcrEngines();
}

export {
  recognizeImageWithTesseract,
  recognizeImageDetailed,
  ensureTraineddata,
  disposeOcrEngines,
  resetOcrEngineCaches,
  isPaddleAvailable,
};
